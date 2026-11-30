"""Check that registration uses the enforced profile at both launch paths."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


root = Path(__file__).resolve().parents[1]
manager = (root / "Silent/Services/VpnManager.swift").read_text(encoding="utf-8")
view_model = (root / "Silent/ViewModels/MainViewModel.swift").read_text(encoding="utf-8")

swift_fixture = r'''
import Foundation

enum State { case disconnected, connected, connecting }
enum Level { case error }

@MainActor
final class VPN {
    var state: State = .connected
    var sceneDiscardCount = 0
    var stopSucceeds = true
    var discardDuringStop = false
    var stops = 0
    func refresh() async {}
    func disconnect() async -> Bool {
        stops += 1
        if discardDuringStop { sceneDiscardCount += 1 }
        if stopSucceeds { state = .disconnected }
        return stopSucceeds
    }
}

@MainActor
final class Registration {
    let vpn = VPN()
    var registrationEmail: String? = "fixture@example.invalid"
    var bootstrapStarting = false
    var bootstrapExpired = false
    var bootstrapActive = true
    var bootstrapFailed = false
    var bootstrapMailReady = false
    var bootstrapAttempted = true
    var bootstrapDeadline: Date? = .distantFuture
    var starts = 0

    func logConnection(_ message: String, level: Level) {}
    func startBootstrap(registrationRouting: Bool) async {
        precondition(registrationRouting && vpn.state == .disconnected)
        precondition(!bootstrapActive && !bootstrapAttempted && !bootstrapStarting && bootstrapDeadline == nil)
        starts += 1
        vpn.state = .connected
        bootstrapActive = true
        bootstrapMailReady = true
    }

    func prepareRegistrationInternet() async {
        PREPARE
    }
}

@main
struct TestRegistration {
    @MainActor static func main() async {
        let warm = Registration()
        await warm.prepareRegistrationInternet()
        precondition(warm.vpn.stops == 1 && warm.starts == 1 && warm.bootstrapMailReady)
        await warm.prepareRegistrationInternet()
        precondition(warm.vpn.stops == 1 && warm.starts == 1)

        let disconnected = Registration()
        disconnected.vpn.state = .disconnected
        await disconnected.prepareRegistrationInternet()
        precondition(disconnected.vpn.stops == 0 && disconnected.starts == 1)

        let stopFailure = Registration()
        stopFailure.vpn.stopSucceeds = false
        await stopFailure.prepareRegistrationInternet()
        precondition(stopFailure.starts == 0 && !stopFailure.bootstrapMailReady && stopFailure.bootstrapFailed)
        precondition(stopFailure.bootstrapDeadline == .distantFuture)

        let discarded = Registration()
        discarded.vpn.discardDuringStop = true
        await discarded.prepareRegistrationInternet()
        precondition(discarded.starts == 0 && !discarded.bootstrapMailReady)
    }
}
'''


class RegistrationTunnelTest(unittest.TestCase):
    def test_new_mail_tunnel_enforces_default_routes_system_wide(self):
        self.assertIn("proto.includeAllNetworks = config.registrationRouting == true", manager)
        self.assertNotIn("proto.enforceRoutes = config.registrationRouting == true", manager)

    def test_warm_api_only_tunnel_is_replaced_before_reporting_mail_ready(self):
        prepare = view_model.split("private func prepareRegistrationInternet()", 1)[1].split("func toggleAppearance()", 1)[0]
        self.assertIn("if bootstrapMailReady { return }", prepare)
        self.assertIn("let stopped = await vpn.disconnect()", prepare)
        self.assertIn("guard stopped else {", prepare)
        self.assertIn("await startBootstrap(registrationRouting: true)", prepare)
        self.assertNotIn("vpn.enableRegistrationInternet()", prepare)

    @unittest.skipUnless(shutil.which("swiftc"), "Swift compiler is unavailable")
    def test_registration_handoff_at_runtime(self):
        signature = "private func prepareRegistrationInternet() async {"
        prepare = view_model.split(signature, 1)[1].split("\n    }", 1)[0]
        with tempfile.TemporaryDirectory(prefix="silent-registration-") as directory:
            program = Path(directory) / "Registration.swift"
            binary = Path(directory) / "registration"
            program.write_text(swift_fixture.replace("        PREPARE", prepare), encoding="utf-8")
            subprocess.run(["swiftc", "-parse-as-library", str(program), "-o", str(binary)], check=True, timeout=60)
            subprocess.run([str(binary)], check=True, timeout=10)


if __name__ == "__main__":
    unittest.main()
