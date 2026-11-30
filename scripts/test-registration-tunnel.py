"""Check the registration route at its VPN builder and confirmation entry point."""
from pathlib import Path
import unittest


source = Path(__file__).resolve().parents[1] / "app/src/main/kotlin/com/silent/vpn"
helper = (source / "vpn/WireGuardHelper.kt").read_text(encoding="utf-8")
service = (source / "service/SilentGoBackendVpnService.kt").read_text(encoding="utf-8")
view_model = (source / "MainViewModel.kt").read_text(encoding="utf-8")


class RegistrationTunnelTest(unittest.TestCase):
    def test_full_bootstrap_blocks_ipv6_underlay_for_any_mail_client(self):
        # GoBackend calls allowFamily(AF_INET6) when AllowedIPs excludes TURN.
        # setBlocking() alone only changes the file descriptor's I/O mode.
        self.assertIn("SiteBypassVpnBuilder(ipv4OnlyBootstrap)", service)
        self.assertIn("if (ipv4OnlyBootstrap && family == OsConstants.AF_INET6) return this", service)
        self.assertIn("val ipv4OnlyBootstrap = Ipv6LeakPolicy.useIpv4OnlyBootstrap(", helper)

    def test_successful_registration_gives_mail_a_fresh_window(self):
        register = view_model.split("    fun register(", 1)[1].split("    private suspend fun registerAttempt(", 1)[0]
        self.assertIn("startBootstrapSessionTimeout(appContext, forceNewDeadline = true)", register)
        self.assertLess(register.index("_regDone.value = true"), register.index("forceNewDeadline = true"))


if __name__ == "__main__":
    unittest.main()
