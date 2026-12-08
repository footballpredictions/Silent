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
        val stopped get() = polls >= stopsAfterPolls
        fun isDown(): Boolean {
            polls++
            return stopped
        }
    }

    /**
     * Обратные вызовы помечены отдельно от внутренних шагов [LoginVpnHandoff]:
     * порядок внутренних шагов читается из `handoff.performed`, порядок вызовов — из `events`.
     */
    private class Script(val service: Service, private val offerPassword: Boolean = true) {
        val events = mutableListOf<String>()
        val handoff = LoginVpnHandoff(
            stopMainWaiter = { events += "cb-stop-waiter" },
            stopTemporary = { events += "cb-stop-temporary" },
            isServiceDown = service::isDown,
            resetState = { events += "cb-reset" },
            openMain = { events += "cb-open-main" },
            offerSavedPassword = { if (offerPassword) events += "cb-offer-password" },
            log = { events += "cb-log:$it" },
        )

        suspend fun run() = handoff.run(cancelPendingConnect = { events += "cb-cancel-connect" })
    }

    @Test
    fun `the temporary service is awaited before the main screen opens`() = runTest {
        val script = Script(Service(stopsAfterPolls = 3))
        script.run()
        assertEquals(
            listOf(
                "stop-main-waiter",
                "stop-temporary",
                "service-down",
                "reset-state",
                "open-main",
                "offer-password",
            ),
            script.handoff.performed,
        )
        assertEquals(
            listOf(
                "cb-cancel-connect",
                "cb-stop-waiter",
                "cb-stop-temporary",
                "cb-reset",
                "cb-open-main",
                "cb-offer-password",
            ),
            script.events,
        )
        // Сервис ещё «работал», когда временный VPN остановили: переход доспрашивал его, а не шёл дальше.
        assertTrue(script.service.polls >= 2)
    }

    @Test
    fun `the handoff never starts the main vpn by itself`() = runTest {
        // Владелец: после входа (и с CALL IN, и на Teams) тумблер основного VPN остаётся выключенным.
        val script = Script(Service(stopsAfterPolls = 1))
        script.run()
        assertFalse(script.handoff.performed.contains("start-main"))
        assertFalse(script.events.any { it.contains("connect") && it != "cb-cancel-connect" })
        assertEquals("open-main", script.handoff.performed[script.handoff.performed.size - 2])
    }

    @Test
    fun `the main vpn is not left waiting forever when the service will not stop`() = runTest {
        val script = Script(Service(stopsAfterPolls = Int.MAX_VALUE))
        script.run()
        val performed = script.handoff.performed
        assertTrue(performed.contains("service-down-timeout"))
        assertTrue(performed.indexOf("service-down-timeout") < performed.indexOf("reset-state"))
        assertTrue(performed.contains("open-main"))
        assertTrue(script.events.any { it.startsWith("cb-log:") })
    }

    @Test
    fun `the password window is offered last and only when asked`() = runTest {
        val script = Script(Service(stopsAfterPolls = 1), offerPassword = false)
        script.run()
        val performed = script.handoff.performed
        assertTrue(performed.indexOf("reset-state") < performed.indexOf("open-main"))
        assertTrue(performed.indexOf("open-main") < performed.indexOf("offer-password"))
        assertFalse(script.events.contains("cb-offer-password"))
    }
}
