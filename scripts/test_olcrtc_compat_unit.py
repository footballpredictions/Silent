"""Compatibility for old clients and WDTT placement. Runs without a database."""
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.api import vpn
from app.services import hive_service, olcrtc2_settings
from app.services.olcrtc2_assign import pool_stats
from app.services.olcrtc_rooms_db import render_unit_yaml
from app.services.olcrtc_settings import is_placeholder_room, normalize_room_id, parse_settings


class LegacyTransportTest(unittest.IsolatedAsyncioTestCase):
    def test_existing_admin_room_preview_stays_provider_specific(self):
        settings = parse_settings({"crypto_key": "a" * 64})
        room_id = normalize_room_id("telemost", "https://telemost.yandex.ru/j/72153214476536")
        self.assertEqual(room_id, "72153214476536")
        self.assertFalse(is_placeholder_room(room_id))
        room = SimpleNamespace(provider="telemost", unit_name="pc-telemost",
                               data_dir="data-pc-telemost", room_url=room_id)
        preview = render_unit_yaml(settings, room)
        self.assertIn("provider: telemost", preview)
        self.assertIn('id: "72153214476536"', preview)
        self.assertIn("data-pc-telemost", preview)
        self.assertNotIn("wbstream", preview)

    async def test_admin_counters_keep_existing_sessions_and_idle_rooms_separate(self):
        rooms = Mock()
        rooms.scalars.return_value.all.return_value = [
            SimpleNamespace(id=1, status="active", device_type="android"),
            SimpleNamespace(id=2, status="active", device_type="pc"),
            SimpleNamespace(id=3, status="error"),
        ]
        counts = [Mock(scalar=Mock(return_value=n)) for n in (1, 0, 1)]
        db = SimpleNamespace(execute=AsyncMock(side_effect=[rooms, *counts]))
        self.assertEqual(await pool_stats(db), {
            "rooms": 3, "active": 2, "online": 1, "sessions": 1,
            "provisioning": 0, "error": 1, "warm_free_pc": 1, "warm_free_android": 0,
        })

    async def test_old_clients_receive_disabled_responses_without_room_assignment(self):
        app = FastAPI()
        app.include_router(vpn.router, prefix="/api")
        app.dependency_overrides[vpn.get_db] = lambda: None
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            for family in ("olcrtc", "olcrtc2"):
                base = f"/api/vpn/{family}"
                response = await client.get(f"{base}-config?device_type=android&provider=telemost")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), {
                    "enabled": False, "crypto_key": "", "socks_host": "127.0.0.1",
                    "socks_port": 8808, "assigned_slot": "", "device_type": "",
                    "pool_denied": True, "pool_denied_detail": "olcrtc disabled",
                    "providers": {}, "session_mode": False,
                })
                for action in ("heartbeat", "room-failure"):
                    response = await client.post(f"{base}-{action}", json={"device_type": "pc"})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json(), {"ok": True, "disabled": True})

    async def test_legacy_exit_addresses_remain_reserved_for_wdtt_balancing(self):
        row = SimpleNamespace(value=json.dumps({
            "enabled": True, "agent_enabled": True, "cell_ip": "192.0.2.10",
            "cells": {"wbstream": "192.0.2.11"},
        }))
        result = Mock()
        result.scalar_one_or_none.return_value = row
        db = SimpleNamespace(execute=AsyncMock(return_value=result))
        settings = await olcrtc2_settings.load_olcrtc2_settings(db)
        self.assertFalse(settings["enabled"])
        self.assertFalse(settings["agent_enabled"])
        reserved = await hive_service.olcrtc_exit_cell_ips(db)
        self.assertEqual(reserved, {"192.0.2.10", "192.0.2.11"})
        for ip in (*reserved, "192.0.2.12"):
            cell = SimpleNamespace(is_queen=False, public_ip=ip)
            self.assertEqual(hive_service.cell_accepts_wdtt_spill(cell, reserved), ip not in reserved)


if __name__ == "__main__":
    unittest.main()
