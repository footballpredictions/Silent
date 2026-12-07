@main enum WorkerPlanCheck {
    static func main() {
        precondition(WorkerPlan.maxHashes == 6, "six call slots, as on Android")
        precondition(WorkerPlan.mainTotal(hashCount: 6, serverStreamCount: 9) == 63,
                     "six slots target the 63 default when the server still says 9")
        precondition(WorkerPlan.mainTotal(hashCount: 6, serverStreamCount: 108) == 108,
                     "a higher server target is kept up to the 108 ceiling")
        precondition(WorkerPlan.mainTotal(hashCount: 99, serverStreamCount: 9) == 63,
                     "slot count is capped at six")
        precondition(WorkerPlan.mainTotal(hashCount: 1, serverStreamCount: 9) == 27,
                     "the account fallback with one call stays within 27")
        precondition(WorkerPlan.mainTotal(hashCount: 1, serverStreamCount: 108) == 27,
                     "one call never exceeds 27 even if the server asks for more")
        precondition(WorkerPlan.mainTotal(hashCount: 2, serverStreamCount: 9) == 54,
                     "two calls are capped at 54")
        precondition(WorkerPlan.mainTotal(hashCount: 0, serverStreamCount: 9) == 27,
                     "no slot counts as one")
        precondition(WorkerPlan.bootstrap == 3, "temporary VPN stays at 3 workers")
        for slots in 1...6 {
            for server in [0, 9, 18, 63, 72, 108, 500] {
                let total = WorkerPlan.mainTotal(hashCount: slots, serverStreamCount: server)
                precondition(total % WorkerPlan.perGroup == 0, "worker target is a multiple of 9")
                precondition(total >= WorkerPlan.perGroup, "worker target is at least one group")
                precondition(total <= WorkerPlan.maxTotal(hashCount: slots), "worker target respects the per-slot ceiling")
                precondition(total <= WorkerPlan.maxTotal, "worker target respects the total ceiling")
            }
        }
        print("PASS: main VPN targets 63 workers on six call slots")
    }
}
