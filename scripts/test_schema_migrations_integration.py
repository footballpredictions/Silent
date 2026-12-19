"""PostgreSQL 16 integration tests. Each test owns a disposable private schema."""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from uuid import uuid4

from sqlalchemy import event, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
TEST_URL = os.environ.get("SILENT_TEST_DATABASE_URL")
if TEST_URL:
    url = make_url(TEST_URL)
    if (url.drivername != "postgresql+asyncpg" or url.host not in ("127.0.0.1", "::1")
            or url.database != "silent_test" or url.query):
        raise SystemExit("Use a local PostgreSQL database named silent_test without URL overrides")
    os.environ["DATABASE_URL"] = TEST_URL
    os.environ["VPN_SERVER_IP"] = "192.0.2.1"
    os.environ["ADMIN_LOGIN"] = "example@test.invalid"


@unittest.skipUnless(TEST_URL, "set SILENT_TEST_DATABASE_URL to run with local PostgreSQL")
class SchemaTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from app import schema_migrations
        self.schema = schema_migrations
        self.name = "test_" + uuid4().hex
        self.engine = create_async_engine(TEST_URL, connect_args={
            "server_settings": {"search_path": self.name, "statement_timeout": "5000"}
        })
        async with self.engine.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA "{self.name}"'))

    async def asyncTearDown(self):
        async with self.engine.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{self.name}" CASCADE'))
        await self.engine.dispose()

    async def test_fresh_install_and_repeat_under_read_lock(self):
        with self.assertRaises(RuntimeError):
            await self.schema.require_current(self.engine)
        self.assertTrue(await self.schema.migrate(self.engine))
        await self.schema.require_current(self.engine)
        async with self.engine.begin() as reader:
            for table in ("hive_cells", "devices", "payments", "availability_reports"):
                await reader.execute(text(f"SELECT 1 FROM {table} LIMIT 1"))
            self.assertFalse(await asyncio.wait_for(self.schema.migrate(self.engine), 2))

    async def test_upgrade_preserves_live_device_and_rolls_back_on_error(self):
        from app.models import Device, User, HiveCell
        from sqlalchemy.ext.asyncio import async_sessionmaker

        await self.schema.migrate(self.engine)
        async with async_sessionmaker(self.engine, expire_on_commit=False)() as session:
            user = User(email="owner@test.invalid", password_hash="test")
            cell = HiveCell(name="Test", public_ip="192.0.2.2")
            session.add_all((user, cell))
            await session.flush()
            device = Device(user_id=user.id, device_fingerprint="fixture", device_type="android",
                            device_name="test", cell_id=cell.id, preferred_server="server2",
                            wg_live_public_key="existing", is_active=True, is_connected=True)
            session.add(device)
            await session.commit()
        async with self.engine.begin() as conn:
            await conn.execute(text("DELETE FROM hive_schema_migrations WHERE name=:name"),
                               {"name": self.schema.VERSION})
            await conn.execute(text("ALTER TABLE devices DROP COLUMN wg_live_address"))
            await conn.execute(text(
                "ALTER TABLE hive_schema_migrations ADD CONSTRAINT fail_at_end "
                "CHECK (name <> 'api_schema_v1')"
            ))
        from sqlalchemy.exc import IntegrityError
        with self.assertRaises(IntegrityError):
            await self.schema.migrate(self.engine)
        async with self.engine.begin() as conn:
            self.assertFalse(await conn.scalar(text(
                "SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='devices'::regclass "
                "AND attname='wg_live_address' AND NOT attisdropped)"
            )))
            await conn.execute(text("ALTER TABLE hive_schema_migrations DROP CONSTRAINT fail_at_end"))
        self.assertTrue(await self.schema.migrate(self.engine))
        async with self.engine.connect() as conn:
            actual = (await conn.execute(text(
                "SELECT id, cell_id, preferred_server, wg_live_public_key, is_active, is_connected, "
                "wg_live_address FROM devices"
            ))).one()
            self.assertEqual(tuple(actual), (device.id, cell.id, "server2", "existing", True, True, None))

    async def test_other_migration_fails_fast(self):
        async with self.engine.begin() as conn:
            await conn.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": self.schema.LOCK_ID})
            with self.assertRaisesRegex(RuntimeError, "migration is active"):
                await asyncio.wait_for(self.schema.migrate(self.engine), 2)

    async def test_two_workers_start_while_reader_holds_both_tables(self):
        from app import main, database
        from app.services import hive_incidents, agent_leader
        from contextlib import ExitStack
        from sqlalchemy.ext.asyncio import async_sessionmaker
        from unittest.mock import AsyncMock, patch

        await self.schema.migrate(self.engine)
        statements = []

        @event.listens_for(self.engine.sync_engine, "before_cursor_execute")
        def observe(conn, cursor, statement, params, context, many):
            statements.append(statement.strip().split()[0].upper())

        async def worker():
            async with main.lifespan(main.app):
                self.assertEqual((await main.health())["status"], "ok")

        async with self.engine.begin() as reader:
            await reader.execute(text("SELECT 1 FROM hive_cells LIMIT 1"))
            await reader.execute(text("SELECT 1 FROM devices LIMIT 1"))
            with ExitStack() as stack:
                sessions = async_sessionmaker(self.engine, expire_on_commit=False)
                # The reader and both simulated workers share the test pool. Dispose once in teardown.
                stack.enter_context(patch.object(type(self.engine), "dispose", new_callable=AsyncMock))
                stack.enter_context(patch.object(main, "engine", self.engine))
                stack.enter_context(patch.object(database, "AsyncSessionLocal", sessions))
                stack.enter_context(patch.object(hive_incidents, "AsyncSessionLocal", sessions))
                stack.enter_context(patch.object(agent_leader, "start_when_leader", return_value=None))
                await asyncio.wait_for(asyncio.gather(worker(), worker()), 4)
            self.assertFalse({"ALTER", "CREATE", "DROP", "TRUNCATE", "UPDATE", "INSERT", "DELETE"} & set(statements))

    async def test_adopt_running_v1_without_replaying_ddl_or_data_fixes(self):
        await self.schema.migrate(self.engine)
        async with self.engine.begin() as conn:
            await conn.execute(text("DELETE FROM hive_schema_migrations WHERE name='api_schema_v1'"))
        async with self.engine.begin() as reader:
            await reader.execute(text("SELECT 1 FROM devices LIMIT 1"))
            await reader.execute(text("SELECT 1 FROM hive_cells LIMIT 1"))
            self.assertTrue(await self.schema.migrate(self.engine, adopt_v1=True))
            self.assertFalse(await self.schema.migrate(self.engine, adopt_v1=True))
        await self.schema.require_current(self.engine)

    async def test_adoption_rejects_an_incomplete_schema(self):
        await self.schema.migrate(self.engine)
        async with self.engine.begin() as conn:
            await conn.execute(text("DELETE FROM hive_schema_migrations WHERE name='api_schema_v1'"))
            await conn.execute(text("ALTER TABLE devices DROP COLUMN wg_live_address"))
        with self.assertRaisesRegex(RuntimeError, "wg_live_address"):
            await self.schema.migrate(self.engine, adopt_v1=True)
        with self.assertRaises(RuntimeError):
            await self.schema.require_current(self.engine)


if __name__ == "__main__":
    unittest.main()
