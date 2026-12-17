import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import hive_tunnel_broker as broker
from app.services import hive_tunnel_acl as acl


CELL = "123456781234567890abcdef12345678"


class TunnelBrokerTest(unittest.TestCase):
    def setUp(self):
        # The API runs on Linux. Windows Python builds may omit AF_UNIX.
        if not hasattr(acl.socket, "AF_UNIX"):
            family = patch.object(acl.socket, "AF_UNIX", 1, create=True)
            family.start()
            self.addCleanup(family.stop)

    def test_only_fixed_operations_with_canonical_arguments_reach_helper(self):
        invalid = (
            b"enable - -\n",
            b"remove ../../nginx.conf -\n",
            f"remove {CELL} 93.184.216.34\n".encode(),
            f"add {CELL} 10.1.1.1\n".encode(),
            f"add {CELL} 224.1.1.1\n".encode(),
            f"add {CELL} 300.1.1.1\n".encode(),
            f"add {CELL} 93.184.216.34 extra\n".encode(),
        )
        with patch.object(broker.subprocess, "run") as run:
            for request in invalid:
                with self.subTest(request=request):
                    self.assertEqual(broker.handle(request), b"ERROR\n")
            run.assert_not_called()

        with patch.object(broker.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b"added\n")) as run:
            self.assertEqual(broker.handle(f"add {CELL} 93.184.216.34\n".encode()), b"OK added\n")
            self.assertEqual(run.call_args.args[0], [sys.executable, "-I", broker.HELPER, "add", CELL, "93.184.216.34"])

    def test_api_receives_existing_idempotent_responses(self):
        cases = ((b"OK added\n", True), (b"OK unchanged\n", False), (b"OK\n", None),
                 (b"OK 93.184.216.34\n", "93.184.216.34"))
        for reply, result in cases:
            with self.subTest(reply=reply), patch.object(acl.socket, "socket") as socket:
                connection = socket.return_value.__enter__.return_value
                connection.makefile.return_value = io.BytesIO(reply)
                if isinstance(result, bool):
                    self.assertEqual(acl.allow_cell_tunnel(CELL, "93.184.216.34"), result)
                    connection.sendall.assert_called_once_with(f"add {CELL} 93.184.216.34\n".encode())
                else:
                    self.assertEqual(acl.remove_cell_tunnel(CELL), result)
                    connection.sendall.assert_called_once_with(f"remove {CELL} -\n".encode())
                connection.connect.assert_called_once_with(str(acl.BROKER))

    def test_api_propagates_broker_failure(self):
        with patch.object(broker.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, b"")):
            reply = broker.handle(f"remove {CELL} -\n".encode())
        with patch.object(acl.socket, "socket") as socket:
            socket.return_value.__enter__.return_value.makefile.return_value = io.BytesIO(reply)
            with self.assertRaises(RuntimeError):
                acl.remove_cell_tunnel(CELL)

    def test_presence_includes_only_current_peers_and_device_references(self):
        rows = "live 950\nstale 700\nfuture 1001\nunknown 0\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "passwords.json"
            path.write_text('{"main_password":"secret","devices":{"device":{"pub_key":"live","password":"secret"},'
                            '"boot:same":{"pub_key":"live"},"old":{"pub_key":"stale"}}}', encoding="utf-8")
            with patch.object(broker, "WDTT_DEVICES", path), patch.object(broker.time, "time", return_value=1000), \
                    patch.object(broker.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, rows)) as run:
                self.assertEqual(broker.handle(b"presence\n"), b'OK {"pubs":["live"],"refs":["device"]}\n')
                self.assertEqual(run.call_args.args[0], ["/usr/bin/wg", "show", "wdtt0", "latest-handshakes"])


if __name__ == "__main__":
    unittest.main()
