"""Device-owned hashes: hive must not wait for issuer slots."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.device_owned_hashes import client_uses_device_hashes


class DeviceOwnedHashesHeaderTests(unittest.TestCase):
    def test_header_on(self):
        self.assertTrue(client_uses_device_hashes({"x-device-owned-hashes": "1"}))
        self.assertTrue(client_uses_device_hashes({"X-Device-Owned-Hashes": "1"}))

    def test_header_off_for_old_clients(self):
        self.assertFalse(client_uses_device_hashes({}))
        self.assertFalse(client_uses_device_hashes(None))
        self.assertFalse(client_uses_device_hashes({"x-device-owned-hashes": "0"}))


if __name__ == "__main__":
    unittest.main()
