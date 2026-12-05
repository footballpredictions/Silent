package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Test

class VkAccountTokenScraperTest {

    @Test
    fun `relative grant location stays on the same host`() {
        val next = VkAccountTokenScraper.nextUrl(
            "https://oauth.vk.com/authorize?client_id=1",
            "/?act=grant_access&amp;hash=abc",
        )
        assertEquals("https://oauth.vk.com/?act=grant_access&hash=abc", next)
    }
}
