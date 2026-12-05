@main enum WorkerPlanCheck {
    static func main() {
        func expect(_ value: Bool, _ message: String) {
            if !value {
                fputs(message + "\n", stderr)
                exit(1)
            }
        }
        expect(WorkerPlan.mainTotal(hashCount: 4, serverStreamCount: 9) == 72,
               "four hashes must target 72 when the server still says 9")
        expect(WorkerPlan.mainTotal(hashCount: 4, serverStreamCount: 108) == 108,
               "a higher server target is kept up to 27 per hash")
        expect(WorkerPlan.mainTotal(hashCount: 1, serverStreamCount: 9) == 18,
               "one hash defaults to two groups")
        expect(WorkerPlan.mainTotal(hashCount: 2, serverStreamCount: 9) == 36,
               "two hashes default to 36")
        expect(WorkerPlan.bootstrap == 3, "temporary VPN stays at 3 workers")
    }
}
