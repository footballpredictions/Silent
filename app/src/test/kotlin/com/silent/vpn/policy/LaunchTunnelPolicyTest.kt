package com.silent.vpn.policy

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchTunnelPolicyTest {
    @Test
    fun `the login screen owns a running tunnel while the animation ends`() {
        // The phone log: the temporary VPN came up at 06:50:45 and was stopped at 06:50:49
        // when the animation finished. It belongs to the login screen and must stay.
        assertTrue(LaunchTunnelPolicy.ownsLoginTunnel(loggedIn = false, serviceRunning = true))
    }

    @Test
    fun `a logged-in user does not own a login tunnel`() {
        assertFalse(LaunchTunnelPolicy.ownsLoginTunnel(loggedIn = true, serviceRunning = true))
    }

    @Test
    fun `nothing running on the login screen leaves nothing to keep`() {
        assertFalse(LaunchTunnelPolicy.ownsLoginTunnel(loggedIn = false, serviceRunning = false))
    }

    @Test
    fun `the login screen's temporary VPN is never a leftover`() {
        assertFalse(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = false,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = false,
                serviceRunning = true,
                bootstrapMode = true,
                mainTunnelUp = false,
            ),
        )
    }

    @Test
    fun `a logged-in user's leftover temporary tunnel is still stopped`() {
        assertTrue(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = false,
                serviceRunning = true,
                bootstrapMode = true,
                mainTunnelUp = false,
            ),
        )
        // A service that is up without a main tunnel is a leftover too.
        assertTrue(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = false,
                serviceRunning = true,
                bootstrapMode = false,
                mainTunnelUp = false,
            ),
        )
    }

    @Test
    fun `nothing is stopped when the main VPN or an open payment owns the tunnel`() {
        assertFalse(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = true,
                serviceRunning = true,
                bootstrapMode = false,
                mainTunnelUp = true,
            ),
        )
        assertFalse(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = true,
                userOwnsMainVpn = false,
                serviceRunning = true,
                bootstrapMode = true,
                mainTunnelUp = false,
            ),
        )
    }

    @Test
    fun `a working main tunnel is not a leftover`() {
        assertFalse(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = false,
                serviceRunning = true,
                bootstrapMode = false,
                mainTunnelUp = true,
            ),
        )
    }

    @Test
    fun `nothing running leaves nothing to stop`() {
        assertFalse(
            LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = true,
                paymentOwnsTunnel = false,
                userOwnsMainVpn = false,
                serviceRunning = false,
                bootstrapMode = false,
                mainTunnelUp = false,
            ),
        )
    }
}
