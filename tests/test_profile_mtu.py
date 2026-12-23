"""Run the actual packaged shell MTU policy, including bootstrap isolation."""
import unittest
import test_path_runtime as runtime


@unittest.skipUnless(runtime.SHELL, 'POSIX shell required')
class ProfileMtuTests(unittest.TestCase):
    run_shell = runtime.RouterRuntimeTests.run_shell

    def test_metadata_validation_and_bootstrap(self):
        lines = self.run_shell(r'''
jsonfilter() { echo "$RECOMMENDED"; }
for RECOMMENDED in 1420 1200 1280 0 9000 bad ''; do
  sv_path_profile_mtu fixture
done
touch "$SV_RUN/bootstrap"
RECOMMENDED=1420
sv_path_profile_mtu fixture
''', library='path.sh')
        self.assertEqual(lines, ['1420', '1200', '1280', '1200', '1200', '1200', '1200', '1280'])

    def test_legacy_desktop_slot_defaults_without_a_profile_mtu(self):
        lines = self.run_shell(r'''
jsonfilter() {
    case "$4" in
        '@.selected_server') printf '%s\n' "$slot" ;;
        '@.server_ip') printf '%s\n' "$peer" ;;
    esac
}
slot=server4 peer=192.0.2.4 sv_path_profile_mtu fixture
slot=server3 peer=192.0.2.3 sv_path_profile_mtu fixture
slot='' peer=78.17.74.27 sv_path_profile_mtu fixture
''', library='path.sh')
        self.assertEqual(lines, ['1200', '1420', '1420'])

    def test_firewall_clamps_ipv4_mss_and_rejects_quic_only_below_1280(self):
        for mtu, mss in ((1200, 1160), (1280, 1240), (1420, 1380)):
            with self.subTest(mtu=mtu):
                lines = self.run_shell(f'mtu={mtu}\n' + r'''
sv_path_mss_rules "$mtu"
if sv_path_quic_needs_tcp "$mtu"; then echo tcp; else echo quic; fi
''', library='path.sh')
                self.assertEqual(lines[-1], 'tcp' if mtu == 1200 else 'quic')
                self.assertEqual(len(lines), 3)
                for direction, rule in zip(('oifname', 'iifname'), lines):
                    self.assertIn(f'meta nfproto ipv4 {direction} "svpath"', rule)
                    self.assertIn(f'maxseg size > {mss} tcp option maxseg size set {mss}', rule)

    def test_connect_uses_profile_of_the_server_selected_after_caching(self):
        lines = self.run_shell(r'''
printf 'server4\n' > "$SV_RUN/preferred"
printf 'server4\n' > "$SV_VAR/vpn-config.json"
uci() {
    case "$1:$2" in
        -q:get) cat "$SV_RUN/preferred" ;;
        -q:set) printf '%s\n' "${3#*=}" > "$SV_RUN/preferred" ;;
        -q:commit) : ;;
    esac
}
jsonfilter() {
    case "$4" in
        '@.selected_server') cat "$2" ;;
        '@.wg_mtu') if [ "$(cat "$2")" = server3 ]; then echo 1420; else echo 1200; fi ;;
        *) echo fixture ;;
    esac
}
sv_fingerprint() { echo fixture; }
sv_hive_post() { echo "$SV_RUN/accepted"; }
sv_hive_register_device() { echo "$SV_RUN/accepted"; }
sv_bootstrap_up() { :; }
sv_hive_connect() { :; }
sv_cloak_start() { printf 'peer %s\n' "$(cat "$1")"; }
sv_cloak_wait() { :; }
sv_path_up_from_json() { printf 'mtu %s\n' "$(sv_path_profile_mtu "$1")"; }
echo 'sv_ru_apply() { :; }' > "$SV_LIB/ru-direct.sh"
printf 'server3\n' > "$SV_RUN/accepted"
sv_hive_preferred server3 >/dev/null || exit 1
[ ! -e "$SV_VAR/vpn-config.json" ] || echo stale-cache
# An older background fetch can finish just after the selection.
printf 'server4\n' > "$SV_VAR/vpn-config.json"
sv_connect_full || exit 1
''', library='session.sh')
        self.assertEqual(lines, ['peer server3', 'mtu 1420'])

    def test_failed_server_selection_keeps_the_previous_profile(self):
        lines = self.run_shell(r'''
printf 'server4\n' > "$SV_RUN/preferred"
printf 'server4\n' > "$SV_VAR/vpn-config.json"
uci() {
    case "$1:$2" in
        -q:get) cat "$SV_RUN/preferred" ;;
        -q:set) printf '%s\n' "${3#*=}" > "$SV_RUN/preferred" ;;
        -q:commit) : ;;
    esac
}
jsonfilter() { cat "$2"; }
sv_fingerprint() { echo fixture; }
sv_hive_post() { echo "$SV_RUN/rejected"; }
for reply in rejected server1; do
    printf '%s\n' "$reply" > "$SV_RUN/rejected"
    if sv_hive_preferred server3 >/dev/null; then echo unexpected-success; fi
done
cat "$SV_RUN/preferred" "$SV_VAR/vpn-config.json"
''', library='session.sh')
        self.assertEqual(lines, ['server4', 'server4'])


if __name__ == '__main__':
    unittest.main()
