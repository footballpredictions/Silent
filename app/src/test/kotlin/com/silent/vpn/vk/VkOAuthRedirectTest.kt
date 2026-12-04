package com.silent.vpn.vk

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VkOAuthRedirectTest {

    @Test
    fun `authorize url with blank html in query is not the return page`() {
        val url = VkOAuthUrls.buildAuthorizeUrl("st1")
        assertTrue(url.contains("blank.html"))
        assertFalse(VkOAuthRedirect.isBlankPage(url))
    }

    @Test
    fun `blank html path is the return page`() {
        assertTrue(VkOAuthRedirect.isBlankPage("https://oauth.vk.ru/blank.html"))
        assertTrue(VkOAuthRedirect.isBlankPage("https://oauth.vk.ru/blank.html#access_token=x"))
        assertTrue(VkOAuthRedirect.isBlankPage("https://oauth.vk.com/blank.html?foo=1"))
    }
}
