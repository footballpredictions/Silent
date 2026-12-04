package com.silent.vpn.vk

import org.json.JSONObject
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

    @Test
    fun `current calls parser reads nested active call ids`() {
        val body = JSONObject(
            """
            {"response":{"items":[
              {"active_call":{"call_id":"call-one"}},
              {"call_id":"call-two"}
            ]}}
            """.trimIndent(),
        )
        assertEquals(listOf("call-one", "call-two"), VkCallApi.parseCurrentCallIds(body))
    }

    @Test
    fun `current calls parser reads id field`() {
        val body = JSONObject("""{"items":[{"id":"call-three"}]}""")
        assertEquals(listOf("call-three"), VkCallApi.parseCurrentCallIds(body))
    }

    @Test
    fun `force finish sends only call id`() {
        val fields = VkCallApi.formFields(mapOf("call_id" to "abc"))
        assertEquals("abc", fields.first { it.first == "call_id" }.second)
        assertFalse(fields.any { it.first == "access_token" })
    }
}
