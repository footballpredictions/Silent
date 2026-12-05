@main enum WorkerPlanCheck {
    static func main() {
        precondition(WorkerPlan.mainTotal(hashCount: 4, serverStreamCount: 9) == 72,
                     "four hashes must target 72 when the server still says 9")
        precondition(WorkerPlan.mainTotal(hashCount: 4, serverStreamCount: 108) == 108,
                     "a higher server target is kept up to 27 per hash")
        precondition(WorkerPlan.mainTotal(hashCount: 1, serverStreamCount: 9) == 18,
                     "one hash defaults to two groups")
        precondition(WorkerPlan.mainTotal(hashCount: 2, serverStreamCount: 9) == 36,
                     "two hashes default to 36")
        precondition(WorkerPlan.bootstrap == 3, "temporary VPN stays at 3 workers")
        print("PASS: main VPN targets 72 workers")
    }
}
