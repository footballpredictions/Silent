package com.silent.vpn.policy

internal object PaymentVpnLifetime {
    const val LIMIT_MS = 2 * 60 * 1_000L

    fun deadline(nowMs: Long, existingDeadlineMs: Long): Long =
        existingDeadlineMs.takeIf { it != 0L } ?: nowMs + LIMIT_MS

    fun remaining(nowMs: Long, deadlineMs: Long): Long =
        (deadlineMs - nowMs).takeIf { it in 1..LIMIT_MS } ?: 0L
}
