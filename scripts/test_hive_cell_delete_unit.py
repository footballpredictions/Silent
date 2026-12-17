"""Verify tunnel access changes through the admin cell deletion route."""
from __future__ import annotations

import sys
import unittest
import uuid
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.api import hive
from app.services import hive_profiles


class CellDeletionTests(unittest.TestCase):
    def setUp(self):
        self.cell = SimpleNamespace(id=uuid.uuid4(), is_queen=False, status="active")
        self.events = []
        result = Mock()
        result.scalar_one_or_none.return_value = self.cell
        self.db = SimpleNamespace(
            execute=AsyncMock(return_value=result),
            get=AsyncMock(return_value=self.cell),
            delete=AsyncMock(side_effect=lambda _: self.events.append("delete")),
            commit=AsyncMock(side_effect=lambda: self.events.append("commit")),
            rollback=AsyncMock(),
        )
        app = FastAPI()
        app.include_router(hive.router)
        app.dependency_overrides[hive.get_admin_credentials] = lambda: True
        app.dependency_overrides[hive.get_db] = lambda: self.db
        self.http = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.http.close)
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.assigned = stack.enter_context(patch.object(hive.hive_service, "count_assigned_on_cell", new_callable=AsyncMock, return_value=0))
        stack.enter_context(patch.object(hive.hive_service, "count_online_on_cell", new_callable=AsyncMock, return_value=0))
        stack.enter_context(patch.object(hive_profiles, "get_profile", new_callable=AsyncMock, return_value={"state": "ready"}))
        self.remove = stack.enter_context(patch.object(
            hive.hive_provision_service, "remove_cell_tunnel", side_effect=self.revoke,
        ))
        self.restore = stack.enter_context(patch.object(hive.hive_provision_service, "allow_cell_tunnel"))

    def revoke(self, cell_id):
        self.assertEqual(cell_id, str(self.cell.id))
        self.events.append("revoke")
        return "93.184.216.34"

    def request(self, force=False):
        return self.http.delete(f"/admin/hive/cells/{self.cell.id}", params={"force": force})

    def test_idle_cell_revokes_before_delete(self):
        self.assertEqual(self.request().status_code, 200)
        self.assertEqual(self.events, ["revoke", "delete", "commit"])

    def test_forced_offline_delete_with_devices_is_refused(self):
        self.cell.status = "offline"
        self.assigned.return_value = 1
        self.assertEqual(self.request(force=True).status_code, 409)
        self.remove.assert_not_called()
        self.db.delete.assert_not_called()

    def test_nginx_failure_leaves_cell_registered(self):
        self.remove.side_effect = RuntimeError("reload refused")
        self.assertEqual(self.request().status_code, 503)
        self.db.delete.assert_not_called()

    def test_failed_database_commit_restores_the_original_address(self):
        self.db.commit.side_effect = RuntimeError("commit failed")
        self.assertEqual(self.request().status_code, 500)
        self.db.rollback.assert_awaited_once()
        self.restore.assert_called_once_with(str(self.cell.id), "93.184.216.34")

    def test_lost_commit_acknowledgement_does_not_restore_deleted_cell(self):
        self.db.commit.side_effect = RuntimeError("connection closed")
        self.db.get.return_value = None
        self.assertEqual(self.request().status_code, 500)
        self.restore.assert_not_called()


if __name__ == "__main__":
    unittest.main()
