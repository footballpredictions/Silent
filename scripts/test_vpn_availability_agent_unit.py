"""Check proof, network control, and target selection without VPN credentials."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import vpn_availability_agent as agent


DIRECT = ('198.51.100.1', 'RU')
ROW = {'id': 'a', 'slot': 'server2', 'endpoint': '198.51.100.2|56000|56001'}
PROFILE = {'server_ip': '198.51.100.2', 'server_port': 56000, 'selected_server': 'server2',
           'vk_hashes': ['fixture'], 'wdtt_password': 'fixture', 'server_public_key': 'peer'}
CONFIG = {'api_url': 'https://example.test', 'device_fingerprint': 'test-device', 'app_version': '1.0.175',
          'wdtt_binary': '/opt/silent/transport'}


class VpnAgentTests(unittest.TestCase):
    def check(self):
        return agent.check_server(CONFIG, {}, ROW, '192.0.2.1', DIRECT)

    def test_two_tunnel_failures_with_working_control(self):
        with (patch.object(agent, 'api', return_value=PROFILE),
              patch.object(agent, 'check_tunnel', return_value='failed') as tunnel,
              patch.object(agent, 'trace', return_value=DIRECT)):
            self.assertEqual(self.check(), 'failed')
            self.assertEqual(tunnel.call_count, 2)

    def test_success_is_discarded_after_source_changes(self):
        with (patch.object(agent, 'api', return_value=PROFILE),
              patch.object(agent, 'check_tunnel', return_value='available') as tunnel,
              patch.object(agent, 'trace', return_value=('192.0.2.3', 'US'))):
            self.assertEqual(self.check(), 'unchecked')
            tunnel.assert_called_once()

    def test_wrong_server_is_not_a_verdict(self):
        with (patch.object(agent, 'api', return_value={**PROFILE, 'selected_server': 'server1'}),
              patch.object(agent, 'check_tunnel') as tunnel):
            self.assertEqual(self.check(), 'unchecked')
            tunnel.assert_not_called()

    def test_tunnel_config_rejects_wrong_peer_and_has_only_loopback_endpoint(self):
        with TemporaryDirectory() as folder:
            config = Path(folder) / 'wg-turn.conf'
            config.write_text('[Interface]\nAddress = 10.66.66.2/32\nPrivateKey = private\n'
                              'DNS = 192.0.2.5\n[Peer]\nPublicKey = peer\n'
                              'AllowedIPs = 10.66.0.0/16\nEndpoint = 192.0.2.1:9999\n')
            address, output = agent.tunnel_config(config, PROFILE, '127.0.0.1:9000')
            self.assertEqual(address, '10.66.66.2/32')
            self.assertIn('Endpoint = 127.0.0.1:9000', output)
            self.assertIn('AllowedIPs = 0.0.0.0/0', output)
            self.assertNotIn('192.0.2.', output)
            with self.assertRaises(ValueError):
                agent.tunnel_config(config, {**PROFILE, 'server_public_key': 'another-peer'}, '127.0.0.1:9000')

    def test_unverified_origin_does_not_read_jobs_or_submit(self):
        with (patch.object(agent.os, 'access', return_value=True),
              patch.object(agent.Path, 'is_absolute', return_value=True),
              patch.object(agent.socket, 'getaddrinfo', return_value=[(0, 0, 0, '', ('192.0.2.5', 443))]),
              patch.object(agent, 'trace', return_value=('198.51.100.1', 'US')),
              patch.object(agent, 'api') as api):
            with self.assertRaisesRegex(ValueError, 'Russian network baseline'):
                agent.sweep(CONFIG)
            api.assert_not_called()


if __name__ == '__main__':
    unittest.main()
