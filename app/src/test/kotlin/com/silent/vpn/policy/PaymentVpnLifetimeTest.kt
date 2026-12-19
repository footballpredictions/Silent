package com.silent.vpn.policy

import org.junit.Assert.assertEquals
import org.junit.Test

class PaymentVpnLifetimeTest {
    @Test fun `a route reconnect only receives the balance of the original two minutes`() {
        val started = 10_000L
        val deadline = PaymentVpnLifetime.deadline(started, 0L)
        assertEquals(130_000L, deadline)
        assertEquals(35_000L, PaymentVpnLifetime.remaining(95_000L, deadline))
        assertEquals(deadline, PaymentVpnLifetime.deadline(95_000L, deadline))
    }

    @Test fun `a payment still pending cannot reopen the VPN after expiration`() {
        val deadline = PaymentVpnLifetime.deadline(10_000L, 0L)
        assertEquals(0L, PaymentVpnLifetime.remaining(deadline, deadline))
        assertEquals(deadline, PaymentVpnLifetime.deadline(140_000L, deadline))
        assertEquals(0L, PaymentVpnLifetime.remaining(140_000L, deadline))
    }

    @Test fun `missing and implausible deadlines do not authorize a VPN`() {
        assertEquals(0L, PaymentVpnLifetime.remaining(10_000L, 0L))
        assertEquals(0L, PaymentVpnLifetime.remaining(10_000L, 130_001L))
    }
}
