package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VkCallApiTest {

    @Test
    fun `authorized calls start form has version and no token field`() {
        val fields = VkCallApi.formFields()
        assertEquals(listOf("v" to "5.199"), fields)
        assertFalse(fields.any { it.first == "access_token" })
        assertTrue(fields.none { it.second.contains("vk1.") })
    }
}
