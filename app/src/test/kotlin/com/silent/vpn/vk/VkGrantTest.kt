package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VkGrantTest {

    @Test
    fun `permanent token is accepted`() {
        val step = VkGrant.read(
            "https://oauth.vk.ru/blank.html#access_token=tok&expires_in=0&user_id=42",
        )
        val accepted = step as VkGrant.Step.Accept
        assertEquals("tok", accepted.grant.accessToken)
        assertEquals(42L, accepted.grant.userId)
    }

    @Test
    fun `short token stays on the account form`() {
        val url = "https://oauth.vk.ru/blank.html#access_token=tok&expires_in=86400&user_id=1"
        assertTrue(VkGrant.read(url) is VkGrant.Step.Retry)
    }

    @Test
    fun `silent token does not close the account form`() {
        val url = "https://oauth.vk.ru/blank.html#payload=%7B%22type%22%3A%22silent_token%22%7D"
        assertTrue(VkGrant.read(url) is VkGrant.Step.Hold)
    }

    @Test
    fun `blank return page is not a result`() {
        assertTrue(VkGrant.read("https://oauth.vk.ru/blank.html") is VkGrant.Step.Ignore)
    }

    @Test
    fun `oauth error is shown`() {
        val step = VkGrant.read(
            "https://oauth.vk.ru/blank.html#error=access_denied&error_description=denied",
        ) as VkGrant.Step.Reject
        assertEquals("denied", step.message)
    }
}
