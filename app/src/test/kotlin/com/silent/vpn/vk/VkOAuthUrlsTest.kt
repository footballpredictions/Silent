package com.silent.vpn.vk

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VkOAuthUrlsTest {

    @Test
    fun `authorize url uses implicit token for on-device login`() {
        val url = VkOAuthUrls.buildAuthorizeUrl("st1")
        assertTrue(url.startsWith("https://oauth.vk.com/authorize"))
        assertTrue(url.contains("client_id=${VkOAuthConfig.CLIENT_ID}"))
        assertTrue(url.contains("response_type=token"))
        assertTrue(url.contains("display=mobile"))
        assertTrue(url.contains("state=st1"))
        assertFalse(url.contains("response_type=code"))
        assertFalse(url.contains("client_secret"))
    }

    @Test
    fun `scrape authorize starts at vk calls client without state`() {
        val url = VkOAuthUrls.scrapeAuthorizeUrl()
        assertTrue(url.startsWith("https://oauth.vk.com/authorize"))
        assertTrue(url.contains("display=mobile"))
        assertFalse(url.contains("state="))
    }

    @Test
    fun `interactive page keeps the same grant and shows the account`() {
        val interactive = VkOAuthUrls.interactiveAuthorizeUrl(VkOAuthUrls.buildAuthorizeUrl("st1"))
        assertTrue(interactive.contains("display=page"))
        assertFalse(interactive.contains("display=mobile"))
        assertTrue(interactive.contains("state=st1"))
        assertTrue(interactive.contains("response_type=token"))
    }

    @Test
    fun `logged-in feed is site content not the login form`() {
        assertTrue(VkOAuthUrls.isLoggedInSitePage("https://m.vk.ru/feed"))
        assertTrue(VkOAuthUrls.isLoggedInSitePage("https://vk.ru/feed?section=news"))
        assertFalse(VkOAuthUrls.isLoggedInSitePage("https://vk.ru/"))
        assertFalse(VkOAuthUrls.isLoggedInSitePage("https://m.vk.ru/"))
        assertFalse(VkOAuthUrls.isLoggedInSitePage("https://m.vk.ru/login"))
        assertFalse(VkOAuthUrls.isLoggedInSitePage("https://id.vk.ru/auth?app_id=7793118"))
        assertTrue(VkOAuthUrls.isAuthChallenge("https://id.vk.ru/not_robot_captcha?domain=vk.com"))
        assertTrue(VkOAuthUrls.isAuthChallenge("https://m.vk.ru/login"))
        assertFalse(VkOAuthUrls.isAuthChallenge("https://m.vk.ru/feed"))
        assertFalse(VkOAuthUrls.isLoggedInSitePage(VkOAuthUrls.scrapeAuthorizeUrl()))
    }
}
