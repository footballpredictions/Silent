import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLOAK = (ROOT / "files/usr/lib/silent-vpn/cloak.sh").read_text(encoding="utf-8")
SESSION = (ROOT / "files/usr/lib/silent-vpn/session.sh").read_text(encoding="utf-8")
COMMON = (ROOT / "files/usr/lib/silent-vpn/common.sh").read_text(encoding="utf-8")
PATH = (ROOT / "files/usr/lib/silent-vpn/path.sh").read_text(encoding="utf-8")


class TransportPlanTests(unittest.TestCase):
    def test_main_tunnel_is_six_teams_slots_and_63_workers(self):
        self.assertIn("SV_TEAMS_MAIN_SLOTS", CLOAK)
        self.assertIn("SV_MAIN_WORKERS", CLOAK)
        self.assertIn('-vk-auth-mode "$mode"', CLOAK)
        self.assertIn('mode="${6:-teams}"', CLOAK)
        self.assertIn("WDTT_VK_ACCESS_TOKEN", CLOAK)
        self.assertIn("vkteams-2,vkteams-3,vkteams-4,vkteams-5,vkteams-6,vkteams-7", COMMON)
        self.assertIn("SV_MAIN_WORKERS:-63", COMMON)

    def test_temporary_tunnel_is_one_slot_and_nine_workers(self):
        self.assertIn("sv_cloak_start_bootstrap", CLOAK)
        self.assertIn("SV_TEAMS_BOOTSTRAP_SLOT", CLOAK)
        self.assertIn("SV_BOOTSTRAP_WORKERS:-9", COMMON)
        self.assertIn("vkteams", COMMON)
        self.assertIn("sv_bootstrap_attempt", SESSION)
        self.assertIn("AllowedIPs = 10.66.66.0/24", PATH)
        self.assertIn("bootstrap path up (api only)", PATH)

    def test_gate_starts_the_temporary_channel_before_login(self):
        gate = SESSION.split("sv_gate_up()", 1)[1].split("sv_prepare_fetch()", 1)[0]
        self.assertIn("sv_bootstrap_up", gate)
        self.assertNotIn("sv_session_active", gate)
        self.assertNotIn("sv_cloak_start ", gate)
        self.assertIn("временный канал включён", gate)
        self.assertIn("$SV_RUN/connecting", gate)
        self.assertLess(gate.index("$SV_RUN/connecting"), gate.index("sv_bootstrap_up"))
        self.assertIn("panel.log", COMMON)
        bases = COMMON.split("sv_api_bases()", 1)[1].split("sv_api_base()", 1)[0]
        self.assertLess(bases.index("sv_login_channel_ready"), bases.index("87.58.213.193"))
        fetch = SESSION.split("sv_prepare_fetch()", 1)[1].split("sv_prepare_start()", 1)[0]
        self.assertLess(fetch.index("vpn-config.json"), fetch.index("sv_fetch_config"))

    def test_splash_prepare_fetches_config_without_starting_the_main_tunnel(self):
        fetch = SESSION.split("sv_prepare_fetch()", 1)[1].split("sv_prepare_start()", 1)[0]
        self.assertIn("sv_gate_up", fetch)
        self.assertNotIn("sv_bootstrap_down", fetch)
        self.assertNotIn("sv_cloak_start ", fetch)
        self.assertIn("конфиги получены", SESSION)
        self.assertIn("конфиги не получены", SESSION)
        connect = SESSION.split("sv_connect_full()", 1)[1]
        self.assertLess(connect.index("vpn-config.json"), connect.index("sv_bootstrap_up"))
        self.assertLess(connect.index("sv_bootstrap_up"), connect.index("sv_fetch_config"))

    def test_logout_raises_the_temporary_channel(self):
        logout = SESSION.split("sv_panel_logout()", 1)[1].split("sv_session_active()", 1)[0]
        self.assertLess(logout.index("sv_hive_disconnect"), logout.index("rm -f \"$SV_VAR/access_token\""))
        self.assertLess(logout.index("sv_cloak_stop"), logout.index("sv_gate_up"))
        self.assertIn("disown", logout)
        panel = (ROOT / "web/js/app.js").read_text(encoding="utf-8")
        call = panel.split('act === "call-in"', 1)[1].split('act === "log-open"', 1)[0]
        self.assertNotIn("state.logOpen = true", call)
        self.assertIn("beginCallIn", call)
        self.assertIn("/cgi-bin/silent-api/vk", panel)
        self.assertNotIn("вставьте", panel)
        self.assertIn("oauth.vk.com/authorize", SESSION)
        self.assertIn("sv_vk_wait", SESSION)
        fw = PATH.split("sv_path_fw_pass()", 1)[1].split("\nsv_", 1)[0]
        self.assertLess(fw.index("sv_path_fw_insert"), fw.index("sv_path_fw_reload"))
        self.assertIn("-W 1 10.66.66.1", PATH)
        self.assertNotIn("-W 3 10.66.66.1", PATH)
        html = (ROOT / "web/index.html").read_text(encoding="utf-8")
        self.assertNotIn("launch-line", html)
        self.assertNotIn("launch-line", panel)
        self.assertIn("launch-name", html)

    def test_disconnect_stays_on_the_live_tunnel(self):
        self.assertIn("disconnect skipped: tunnel down", SESSION)
        self.assertLess(SESSION.index("sv_hive_disconnect"), SESSION.index("sv_path_clear || code=1"))


if __name__ == "__main__":
    unittest.main()
