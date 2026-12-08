package com.silent.vpn.policy

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LoginVpnHandoffTest {
    /** Сервис временного VPN уходит не сразу — как на телефоне, где флаг снимается в onDestroy. */
    private class Service(private val stopsAfterPolls: Int) {
        var polls = 0
        val running = true
        val stopped get() = polls >= stopsAfterPolls
        fun isDown(): Boolean {
            if (!running) return true
            polls++
            return stopped
        }
    }

    private class Script(val service: Service, private val offerPassword: Boolean = true) {
        val events = mutableListOf<String>()
        val handoff = LoginVpnHandoff(
            stopMainWaiter = { events += "stop-main-waiter" },
            stopTemporary = { events += "stop-temporary" },
            isServiceDown = { service.isDown().also { if (it) events += "service-down" } },
            resetState = { events += "reset-state" },
            openMain = { events += "open-main" },
            startMain = { events += "start-main" },
            offerSavedPassword = { if (offerPassword) events += "offer-password" },
        )
    }

    @Test
    fun `the main VPN starts only after the temporary service is really gone`() = runTest {
        // The service reports "running" for two polls, like a service whose flag is cleared in onDestroy.
        val script = Script(Service(stopsAfterPolls = 2))
        script.handoff.run(cancelPendingConnect = { script.events += "cancel-connect" })
        assertEquals(
            listOf(
                "cancel-connect",
                "stop-main-waiter",
                "stop-temporary",
                "service-down",
                "reset-state",
                "open-main",
                "start-main",
                "offer-password",
            ),
            script.events,
        )
        // The service was still "running" when the temporary VPN was stopped, and the
        // handoff kept polling instead of starting the main VPN right away.
        assertTrue(script.service.polls >= 2)
    }

    @Test
    fun `a connect that was still waiting for its config is cancelled first`() = runTest {
        val script = Script(Service(stopsAfterPolls = 0))
        script.handoff.run(cancelPendingConnect = { script.events += "cancel-connect" })
        assertEquals("cancel-connect", script.events.first())
        // The waiter is gone before anything is stopped, so it cannot start the main VPN early.
        assertTrue(script.events.indexOf("cancel-connect") < script.events.indexOf("stop-temporary"))
    }

    @Test
    fun `the main VPN is not left waiting forever when the service will not stop`() = runTest {
        val script = Script(Service(stopsAfterPolls = Int.MAX_VALUE))
        val logs = mutableListOf<String>()
        val handoff = LoginVpnHandoff(
            stopMainWaiter = { },
            stopTemporary = { },
            isServiceDown = { script.service.isDown() },
            resetState = { script.events += "reset-state" },
            openMain = { script.events += "open-main" },
            startMain = { script.events += "start-main" },
            offerSavedPassword = { },
            log = { logs += it },
        )
        handoff.run(cancelPendingConnect = { }, serviceStopsWithinMs = 300)
        // Past the limit the handoff goes on: the main VPN must not stay down because of a stuck flag.
        assertEquals(listOf("reset-state", "open-main", "start-main"), script.events)
        assertTrue(logs.single().contains("did not stop"))
        assertFalse(handoff.performed.contains("service-down"))
    }

    @Test
    fun `the password prompt comes last even when there is no temporary VPN`() = runTest {
        val script = Script(Service(stopsAfterPolls = 0))
        script.handoff.run(cancelPendingConnect = { })
        assertEquals("offer-password", script.events.last())
        assertEquals("start-main", script.events[script.events.size - 2])
    }

    @Test
    fun `the main screen opens before the main VPN starts`() = runTest {
        val script = Script(Service(stopsAfterPolls = 1), offerPassword = false)
        script.handoff.run(cancelPendingConnect = { })
        val events = script.events
        assertTrue(events.indexOf("reset-state") < events.indexOf("open-main"))
        assertTrue(events.indexOf("open-main") < events.indexOf("start-main"))
        assertFalse(events.contains("offer-password"))
    }
}
