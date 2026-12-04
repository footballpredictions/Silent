"""Client-owned VK hashes: issuer/checker stay off unless admin turns them on."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models import AppSetting, User, VkHash
from app.services.vk_agent_runtime import disable_hash_agents, role_enabled, set_enabled


class HashAgentsDisabledTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with self.engine.begin() as conn:
            await conn.run_sync(
                lambda c: Base.metadata.create_all(
                    c, tables=[User.__table__, VkHash.__table__, AppSetting.__table__]
                )
            )
        self.db = async_sessionmaker(self.engine, expire_on_commit=False)()

    async def asyncTearDown(self):
        await self.db.close()
        await self.engine.dispose()

    async def test_startup_disable_turns_off_live_agents(self):
        await set_enabled(self.db, None, True)
        self.assertTrue(await role_enabled(self.db, "issuer"))
        self.assertTrue(await role_enabled(self.db, "checker"))
        controls = await disable_hash_agents(self.db)
        self.assertFalse(controls["issuer"])
        self.assertFalse(controls["checker"])
        self.assertFalse(await role_enabled(self.db, "issuer"))
        self.assertFalse(await role_enabled(self.db, "checker"))


if __name__ == "__main__":
    unittest.main()
