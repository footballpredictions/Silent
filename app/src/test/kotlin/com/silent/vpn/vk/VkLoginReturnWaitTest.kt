package com.silent.vpn.vk

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VkLoginReturnWaitTest {
    private val returnPage = "https://oauth.vk.ru/blank.html"

    @Test fun `repeated blank page events finish an incomplete attempt once`() = runTest {
        var timeouts = 0
        val wait = VkLoginReturnWait(this) { timeouts++ }
        wait.pageVisible(returnPage)
        advanceTimeBy(3_000)
        wait.pageVisible(returnPage)
        assertEquals(0, timeouts)
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(1, timeouts)
        wait.pageVisible(returnPage)
        advanceTimeBy(5_000)
        assertEquals(1, timeouts)
    }

    @Test fun `a visible verification form and a closed window never time out`() = runTest {
        var timeouts = 0
        val wait = VkLoginReturnWait(this) { timeouts++ }
        wait.pageVisible(returnPage)
        advanceTimeBy(1_000)
        wait.pageVisible("https://id.vk.ru/authorize")
        advanceTimeBy(10_000)
        assertEquals(0, timeouts)
        wait.pageVisible(returnPage)
        advanceTimeBy(1_000)
        wait.cancel()
        advanceTimeBy(10_000)
        assertEquals(0, timeouts)
    }
}
