package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Parsing of live call lists (parseCurrentCallIds) needs org.json, which is not
// available in JVM unit tests; it is covered on a device. Form fields are tested here.
class VkCallApiTest {

    @Test
    fun `authorized calls start form has version and no token field`() {
        val fields = VkCallApi.formFields()
        assertEquals(listOf("v" to "5.199"), fields)
        assertFalse(fields.any { it.first == "access_token" })
        assertTrue(fields.none { it.second.contains("vk1.") })
    }

    @Test
    fun `force finish sends only call id`() {
        val fields = VkCallApi.formFields(mapOf("call_id" to "abc"))
        assertEquals("abc", fields.first { it.first == "call_id" }.second)
        assertFalse(fields.any { it.first == "access_token" })
    }
}
