package com.silent.vpn.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class LoginReadyCopyTest {

    @Test
    fun `ready line is only the channel and remaining time`() {
        assertEquals("Канал готов", loginReadyLine(null))
        assertEquals("Канал готов. Осталось 2:05", loginReadyLine(125))
        assertEquals("Канал готов. Осталось 0:00", loginReadyLine(0))
    }
}
