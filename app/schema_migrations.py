"""One-shot PostgreSQL schema upgrades. Run with python -m app.schema_migrations."""
import argparse
import asyncio
import logging

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

import app.models  # register all mapped tables
from app.config import settings
from app.database import Base, engine

logger = logging.getLogger(__name__)
VERSION = "api_schema_v1"
# Stable database-local transaction lock, independent of the agents' leader lock.
LOCK_ID = 0x53494C454E544442


async def _is_current(conn: AsyncConnection) -> bool:
    if not await conn.scalar(text("SELECT to_regclass('hive_schema_migrations') IS NOT NULL")):
        return False
    return bool(await conn.scalar(text(
        "SELECT EXISTS (SELECT 1 FROM hive_schema_migrations WHERE name = :name)"
    ), {"name": VERSION}))


async def require_current(db: AsyncEngine) -> None:
    """Worker startup is read-only with respect to the schema."""
    async with db.connect() as conn:
        if not await _is_current(conn):
            raise RuntimeError(f"Missing {VERSION}. Run python -m app.schema_migrations before starting API workers")


async def _check_legacy_v1(conn: AsyncConnection) -> None:
    """Stamp the already migrated live schema without DDL or replaying data updates."""
    expected = {(t.name, col.name) for t in Base.metadata.tables.values() for col in t.columns}
    extra = {
        "availability_client_reports": "id ts stage transport network_type carrier server_slot "
                                       "tunnel_uptime_sec platform app_version detail",
        "availability_reports": "id ts status summary report_json",
        "hive_incident_meta": "meta_key meta_value updated_at",
        "hive_incidents": "id ts severity source category cell_ip cell_name message details hint checks_json",
        "hive_schema_migrations": "name applied_at",
        "standby_token_grants": "token_hash token_type user_id seen_at expires_at",
    }
    expected.update((table, col) for table, cols in extra.items() for col in cols.split())
    actual = await conn.execute(text(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE table_schema = current_schema()"
    ))
    missing = expected.difference(actual)
    if missing:
        raise RuntimeError(f"Cannot adopt incomplete API schema: {sorted(missing)[:5]}")
    prior = {
        "cell_link_cap_v2", "cell_link_cap_v3", "sota3_admin_only_v1", "sota3_ai_exit_v1",
        "olcrtc_cells_no_wdtt_spill_v1", "cell_auto_capacity_v1",
    }
    done = set(await conn.scalars(text("SELECT name FROM hive_schema_migrations")))
    if not prior <= done:
        raise RuntimeError(f"Unapplied migrations: {sorted(prior - done)}")
    if await conn.scalar(text("SELECT EXISTS (SELECT 1 FROM devices WHERE cell_id IS NULL)")):
        raise RuntimeError("Device cell backfill is incomplete")


async def migrate(db: AsyncEngine, *, adopt_v1: bool = False) -> bool:
    async with db.begin() as conn:
        await conn.execute(text("SET LOCAL lock_timeout = '150ms'"))
        await conn.execute(text("SET LOCAL statement_timeout = '15s'"))
        if not await conn.scalar(text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": LOCK_ID}):
            raise RuntimeError("Another API migration is active")
        if await _is_current(conn):
            return False
        if adopt_v1:
            if VERSION != "api_schema_v1":
                raise RuntimeError("Only the initial worker migration can adopt an existing schema")
            await _check_legacy_v1(conn)
        else:
            await _install_v1(conn)
        await conn.execute(text(
            "INSERT INTO hive_schema_migrations(name) VALUES (:name)"
        ), {"name": VERSION})
        return True


async def _install_v1(conn: AsyncConnection) -> None:
    await conn.run_sync(Base.metadata.create_all)
    from app.services.standby_auth_grants import SCHEMA_SQL
    await conn.execute(text(SCHEMA_SQL))
    await conn.execute(text('CREATE INDEX IF NOT EXISTS ix_standby_grants_user ON standby_token_grants(user_id)'))
    await conn.execute(text(
        "ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS label VARCHAR(128) NOT NULL DEFAULT ''"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS client_platform VARCHAR(64)"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS client_mobile BOOLEAN"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS device_fingerprint VARCHAR(128)"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_trusted_devices ADD COLUMN IF NOT EXISTS device_fingerprint VARCHAR(128)"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_trusted_devices ADD COLUMN IF NOT EXISTS device_type VARCHAR(32) NOT NULL DEFAULT 'pc'"
    ))
    await conn.execute(text(
        "ALTER TABLE admin_trusted_devices ALTER COLUMN token_hash DROP NOT NULL"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_admin_trusted_devices_fingerprint "
        "ON admin_trusted_devices (device_fingerprint) WHERE device_fingerprint IS NOT NULL"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS vk_user_id BIGINT"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS vk_linked_at TIMESTAMP"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS vk_config_published_at TIMESTAMP"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_vk_user_id ON users (vk_user_id) WHERE vk_user_id IS NOT NULL"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS vk_link_sessions (
            state VARCHAR(64) PRIMARY KEY,
            user_id UUID REFERENCES users(id),
            code_verifier VARCHAR(128) NOT NULL,
            expires_at TIMESTAMP NOT NULL
        )
    """))
    await conn.execute(text(
        "ALTER TABLE vk_link_sessions ALTER COLUMN user_id DROP NOT NULL"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_link_sessions ADD COLUMN IF NOT EXISTS vk_user_id BIGINT"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_link_sessions ADD COLUMN IF NOT EXISTS bootstrap_hash VARCHAR(255)"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_link_sessions ADD COLUMN IF NOT EXISTS completed BOOLEAN DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_link_sessions ADD COLUMN IF NOT EXISTS purpose VARCHAR(32) DEFAULT 'guest'"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test_user BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS test_mode_excluded BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS test_mode_personal BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS device_limit_override INTEGER"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS bootstrap_hash VARCHAR(255)"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP"
    ))
    await conn.execute(text(
        "UPDATE users u SET last_seen_at = sub.max_ts FROM ("
        "  SELECT user_id, MAX(GREATEST("
        "    COALESCE(last_connected, created_at), created_at"
        "  )) AS max_ts FROM devices GROUP BY user_id"
        ") sub WHERE u.id = sub.user_id AND u.last_seen_at IS NULL"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_hashes ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id)"
    ))
    await conn.execute(text(
        "ALTER TABLE vk_hashes ADD COLUMN IF NOT EXISTS last_error_code INTEGER NOT NULL DEFAULT 0"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_vk_hashes_user_id ON vk_hashes (user_id)"
    ))
    await conn.execute(text(
        "UPDATE users SET is_admin = TRUE WHERE LOWER(email) = LOWER(:admin_email)"
    ), {"admin_email": settings.ADMIN_LOGIN})
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_vk_link_sessions_user_id ON vk_link_sessions (user_id)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS hive_cells (
            id UUID PRIMARY KEY,
            name VARCHAR(128) NOT NULL,
            is_queen BOOLEAN NOT NULL DEFAULT FALSE,
            public_ip VARCHAR(255) NOT NULL,
            wdtt_port INTEGER NOT NULL DEFAULT 56000,
            wg_port INTEGER NOT NULL DEFAULT 56001,
            wg_public_key TEXT DEFAULT '',
            api_url VARCHAR(512),
            api_secret_enc TEXT,
            tunnel_api_url VARCHAR(512),
            max_clients INTEGER NOT NULL DEFAULT 100,
            status VARCHAR(32) NOT NULL DEFAULT 'pending',
            priority INTEGER NOT NULL DEFAULT 100,
            last_seen_at TIMESTAMP,
            last_error TEXT,
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_cells_is_queen ON hive_cells (is_queen)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_cells_status ON hive_cells (status)"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ADD COLUMN IF NOT EXISTS cell_id UUID REFERENCES hive_cells(id)"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ADD COLUMN IF NOT EXISTS preferred_server VARCHAR(16) NOT NULL DEFAULT 'server1'"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ADD COLUMN IF NOT EXISTS wg_live_public_key TEXT"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ADD COLUMN IF NOT EXISTS wg_live_address VARCHAR(50)"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ALTER COLUMN preferred_server TYPE VARCHAR(64)"
    ))
    await conn.execute(text(
        "ALTER TABLE devices ALTER COLUMN preferred_server SET DEFAULT 'server1'"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_devices_cell_id ON devices (cell_id)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS hive_load_samples (
            id UUID PRIMARY KEY,
            cell_id UUID NOT NULL REFERENCES hive_cells(id) ON DELETE CASCADE,
            sampled_at TIMESTAMP NOT NULL DEFAULT NOW(),
            online_count INTEGER NOT NULL DEFAULT 0,
            cpu_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
            memory_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
            network_mbps DOUBLE PRECISION NOT NULL DEFAULT 0,
            network_util_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
            link_capacity_mbps DOUBLE PRECISION NOT NULL DEFAULT 1000
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_load_samples_cell_id ON hive_load_samples (cell_id)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_load_samples_sampled_at ON hive_load_samples (sampled_at)"
    ))
    await conn.execute(text(
        "ALTER TABLE hive_load_samples ADD COLUMN IF NOT EXISTS measurement_version INTEGER NOT NULL DEFAULT 1"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_load_samples_capacity_version "
        "ON hive_load_samples (cell_id, measurement_version, sampled_at)"
    ))
    await conn.execute(text(
        "ALTER TABLE hive_cells ADD COLUMN IF NOT EXISTS link_capacity_mbps DOUBLE PRECISION"
    ))
    await conn.execute(text(
        "UPDATE hive_cells SET link_capacity_mbps = 10000 "
        "WHERE is_queen = false AND (link_capacity_mbps IS NULL OR link_capacity_mbps <= 0) "
        "AND id = (SELECT id FROM hive_cells WHERE is_queen = false "
        "ORDER BY created_at ASC NULLS LAST LIMIT 1)"
    ))
    await conn.execute(text(
        "UPDATE hive_cells SET link_capacity_mbps = 1000 "
        "WHERE is_queen = false AND (link_capacity_mbps IS NULL OR link_capacity_mbps <= 0)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS hive_schema_migrations (
            name VARCHAR(128) PRIMARY KEY,
            applied_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
    """))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS hive_incidents (
            id BIGSERIAL PRIMARY KEY,
            ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            severity VARCHAR(16) NOT NULL,
            source VARCHAR(128) NOT NULL,
            cell_name VARCHAR(255),
            cell_ip VARCHAR(255),
            category VARCHAR(64) NOT NULL,
            hint TEXT NOT NULL DEFAULT '',
            message TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            checks_json TEXT NOT NULL DEFAULT '[]'
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_hive_incidents_ts ON hive_incidents (ts DESC)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS hive_incident_meta (
            meta_key VARCHAR(64) PRIMARY KEY,
            meta_value VARCHAR(255),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """))
    once = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('cell_link_cap_v2') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET link_capacity_mbps = 1000 "
            "WHERE is_queen = false AND link_capacity_mbps = 10000 "
            "AND id <> (SELECT id FROM hive_cells WHERE is_queen = false "
            "ORDER BY created_at ASC NULLS LAST LIMIT 1)"
        ))
    await conn.execute(text(
        "ALTER TABLE hive_load_samples ADD COLUMN IF NOT EXISTS cpu_cores INTEGER"
    ))
    await conn.execute(text(
        "ALTER TABLE hive_load_samples ADD COLUMN IF NOT EXISTS memory_total_gb DOUBLE PRECISION"
    ))
    once_v3 = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('cell_link_cap_v3') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once_v3.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET link_capacity_mbps = 10000 "
            "WHERE is_queen = false AND name ~* '^[[:space:]]*сота[[:space:]]*1([[:space:]]|$)'"
        ))
        await conn.execute(text(
            "UPDATE hive_cells SET link_capacity_mbps = 1000 "
            "WHERE is_queen = false AND name !~* '^[[:space:]]*сота[[:space:]]*1([[:space:]]|$)'"
        ))
    await conn.execute(text(
        "ALTER TABLE hive_cells ADD COLUMN IF NOT EXISTS ssh_password_enc TEXT"
    ))
    await conn.execute(text(
        "ALTER TABLE hive_cells ADD COLUMN IF NOT EXISTS accepts_wdtt BOOLEAN NOT NULL DEFAULT TRUE"
    ))
    await conn.execute(text(
        "ALTER TABLE hive_cells ADD COLUMN IF NOT EXISTS admin_only BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    once_sota3_admin = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('sota3_admin_only_v1') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once_sota3_admin.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET admin_only = TRUE "
            "WHERE is_queen = false AND name ~* '^[[:space:]]*сота[[:space:]]*3([[:space:]]|$)'"
        ))
    await conn.execute(text(
        "ALTER TABLE hive_cells ADD COLUMN IF NOT EXISTS ai_exit BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    once_sota3_ai = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('sota3_ai_exit_v1') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once_sota3_ai.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET ai_exit = TRUE "
            "WHERE is_queen = false AND name ~* '^[[:space:]]*сота[[:space:]]*3([[:space:]]|$)'"
        ))
    once_olcrtc_wdtt = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('olcrtc_cells_no_wdtt_spill_v1') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once_olcrtc_wdtt.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET accepts_wdtt = FALSE "
            "WHERE is_queen = false AND public_ip IN ('87.58.213.193', '78.17.74.27')"
        ))
    once_auto_cap = await conn.execute(text(
        "INSERT INTO hive_schema_migrations (name) VALUES ('cell_auto_capacity_v1') "
        "ON CONFLICT (name) DO NOTHING RETURNING name"
    ))
    if once_auto_cap.rowcount:
        await conn.execute(text(
            "UPDATE hive_cells SET max_clients = 0 WHERE max_clients > 0"
        ))
    # Proxy fleet (SOCKS) — отдельно от VPN; create_all + raw SQL safety net
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS proxy_nodes (
            id UUID PRIMARY KEY,
            name VARCHAR(128) NOT NULL,
            role VARCHAR(32) NOT NULL DEFAULT 'dedicated',
            public_ip VARCHAR(255) NOT NULL,
            ssh_port INTEGER NOT NULL DEFAULT 22,
            socks_port INTEGER NOT NULL DEFAULT 1080,
            socks_user VARCHAR(128) NOT NULL DEFAULT '',
            socks_pass_enc TEXT,
            agent_url VARCHAR(512),
            agent_secret_enc TEXT,
            ssh_password_enc TEXT,
            status VARCHAR(32) NOT NULL DEFAULT 'pending',
            is_primary BOOLEAN NOT NULL DEFAULT FALSE,
            priority INTEGER NOT NULL DEFAULT 100,
            last_seen_at TIMESTAMP,
            last_error TEXT,
            previous_proxy_json TEXT,
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_proxy_nodes_status ON proxy_nodes (status)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_proxy_nodes_public_ip ON proxy_nodes (public_ip)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_proxy_nodes_is_primary ON proxy_nodes (is_primary)"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code VARCHAR(16)"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_user_id UUID REFERENCES users(id)"
    ))
    await conn.execute(text(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_promo_code VARCHAR(50)"
    ))
    await conn.execute(text(
        "ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS first_payment_only BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_referral_code "
        "ON users (referral_code) WHERE referral_code IS NOT NULL"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_users_referred_by_user_id ON users (referred_by_user_id)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS referral_rewards (
            id UUID PRIMARY KEY,
            inviter_id UUID NOT NULL REFERENCES users(id),
            invitee_id UUID NOT NULL UNIQUE REFERENCES users(id),
            status VARCHAR(32) NOT NULL DEFAULT 'pending',
            payment_id UUID REFERENCES payments(id),
            rewarded_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_referral_rewards_inviter_id ON referral_rewards (inviter_id)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_referral_rewards_invitee_id ON referral_rewards (invitee_id)"
    ))
    # YuMoney: идемпотентность нотификаций + аудит суммы + промокод намерения
    await conn.execute(text(
        "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS renewal_daily_rate NUMERIC(18, 8)"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS operation_id VARCHAR(255)"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payments_operation_id "
        "ON payments (operation_id) WHERE operation_id IS NOT NULL"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(10, 2)"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS promo_code VARCHAR(50)"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS support_code VARCHAR(32)"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payments_support_code "
        "ON payments (support_code) WHERE support_code IS NOT NULL"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS subscription_applied "
        "BOOLEAN NOT NULL DEFAULT FALSE"
    ))
    await conn.execute(text(
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS manual_activated_at TIMESTAMP"
    ))
    # Старые completed без support_code не считаем «сиротами»
    await conn.execute(text(
        "UPDATE payments SET subscription_applied = TRUE "
        "WHERE status = 'completed' AND support_code IS NULL "
        "AND subscription_applied = FALSE"
    ))

    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS availability_reports (
            id BIGSERIAL PRIMARY KEY,
            ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            status VARCHAR(16) NOT NULL DEFAULT 'unknown',
            summary TEXT NOT NULL DEFAULT '',
            report_json TEXT NOT NULL DEFAULT '{}'
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_availability_reports_ts "
        "ON availability_reports (ts DESC)"
    ))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS availability_client_reports (
            id BIGSERIAL PRIMARY KEY,
            ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            stage VARCHAR(32) NOT NULL DEFAULT 'unknown',
            transport VARCHAR(16) NOT NULL DEFAULT '',
            network_type VARCHAR(16) NOT NULL DEFAULT '',
            carrier VARCHAR(64) NOT NULL DEFAULT '',
            server_slot VARCHAR(32) NOT NULL DEFAULT '',
            tunnel_uptime_sec INTEGER,
            platform VARCHAR(32) NOT NULL DEFAULT '',
            app_version VARCHAR(32) NOT NULL DEFAULT '',
            detail TEXT NOT NULL DEFAULT ''
        )
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_availability_client_reports_ts "
        "ON availability_client_reports (ts DESC)"
    ))


async def reconcile_runtime() -> None:
    """Run existing configuration reconciliation once before workers are replaced."""
    from app.database import AsyncSessionLocal
    from app.services.hive_service import ensure_queen_cell
    from sqlalchemy import update as sql_update
    from app.models import Device

    async with AsyncSessionLocal() as db:
        try:
            queen = await ensure_queen_cell(db)
            await db.execute(
                sql_update(Device).where(Device.cell_id.is_(None)).values(cell_id=queen.id)
            )
            await db.commit()
            from app.config import settings as app_settings
            from app.services.hive_service import migrate_devices_to_queen, repair_manual_server_cell_ids

            if not app_settings.HIVE_WORKER_ROUTING_ENABLED:
                await migrate_devices_to_queen(db)
            await repair_manual_server_cell_ids(db)
        except Exception as e:
            logger.warning("Hive queen init skipped: %s", e)
        try:
            from app.services.subscription_service import (
                reconcile_stale_test_subscriptions,
                clear_legacy_global_test_flags,
            )
            from app.services.test_mode_settings import is_registration_test_mode_enabled
            fixed = await reconcile_stale_test_subscriptions(db)
            if fixed:
                logger.info("Reconciled %s stale test subscription(s)", fixed)
            if not await is_registration_test_mode_enabled(db):
                legacy = await clear_legacy_global_test_flags(db)
                if legacy:
                    logger.info("Cleared legacy is_test_user on %s user(s)", legacy)
        except Exception as e:
            logger.warning("Test subscription reconcile skipped: %s", e)
        try:
            from app.services.vk_agent_runtime import disable_hash_agents

            await disable_hash_agents(db)
            logger.info("VK hash issuer/checker disabled (hashes are created on the client)")
        except Exception as e:
            logger.warning("VK hash agents disable skipped: %s", e)


async def _main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adopt-v1", action="store_true", help="Verify and stamp an already upgraded installation")
    args = parser.parse_args()
    try:
        changed = await migrate(engine, adopt_v1=args.adopt_v1)
        await require_current(engine)
        if not args.adopt_v1:
            await reconcile_runtime()
        print(f"{VERSION}: {'applied' if changed else 'already current'}")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
