package com.silent.vpn.policy

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CachedConfigPolicyTest {
    @Test
    fun `a config of the current session is usable`() {
        assertTrue(
            CachedConfigPolicy.usableForSession(
                deviceId = "device-new",
                sessionDeviceId = "device-new",
                bootstrap = false,
                loggedIn = true,
            ),
        )
    }

    @Test
    fun `a config from before the login belongs to the old session`() {
        // Login starts a new device session: configs prefetched before it are no longer valid.
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "device-old",
                sessionDeviceId = "device-new",
                bootstrap = false,
                loggedIn = true,
            ),
        )
    }

    @Test
    fun `a bootstrap config is not usable once logged in`() {
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "boot:abcdef",
                sessionDeviceId = "boot:abcdef",
                bootstrap = true,
                loggedIn = true,
            ),
        )
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "boot:abcdef",
                sessionDeviceId = "boot:abcdef",
                bootstrap = false,
                loggedIn = true,
            ),
        )
    }

    @Test
    fun `a bootstrap config is fine on the login screen`() {
        assertTrue(
            CachedConfigPolicy.usableForSession(
                deviceId = "boot:abcdef",
                sessionDeviceId = "boot:abcdef",
                bootstrap = true,
                loggedIn = false,
            ),
        )
    }

    @Test
    fun `without a session no config is usable`() {
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "device-new",
                sessionDeviceId = null,
                bootstrap = false,
                loggedIn = true,
            ),
        )
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "device-new",
                sessionDeviceId = "",
                bootstrap = false,
                loggedIn = true,
            ),
        )
    }

    @Test
    fun `a config without a device is not usable`() {
        assertFalse(
            CachedConfigPolicy.usableForSession(
                deviceId = "",
                sessionDeviceId = "device-new",
                bootstrap = false,
                loggedIn = true,
            ),
        )
    }
}
