package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VkOAuthTokenTest {

    @Test
    fun `parses implicit token from blank html fragment`() {
        val parsed = VkOAuthToken.parse(
            "https://oauth.vk.ru/blank.html#access_token=tok_abc&expires_in=0&user_id=12345",
        )
        assertEquals("tok_abc", parsed?.accessToken)
        assertEquals(12345L, parsed?.userId)
    }

    @Test
    fun `ignores blank html without token`() {
        assertNull(VkOAuthToken.parse("https://oauth.vk.ru/blank.html"))
        assertNull(VkOAuthToken.parse("https://oauth.vk.ru/blank.html#error=access_denied"))
    }
}
