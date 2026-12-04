package com.silent.vpn.vpn

import org.junit.Assert.*
import org.junit.Test

class VkAuthLogPolicyTest {
    @Test fun `only the final group error counts towards a login stop`() {
        assertEquals(2, VkAuthLogPolicy.accountRequiredGroup("[ГРУППА #2] Ошибка кредов: step=preview VK_ACCOUNT_REQUIRED (error_code=960)"))
        assertNull(VkAuthLogPolicy.accountRequiredGroup("[STREAM 200] VK_ACCOUNT_REQUIRED (error_code=9005)"))
        assertNull(VkAuthLogPolicy.accountRequiredGroup("[ГРУППА #2] Ошибка кредов: timeout"))
    }

    @Test fun `logged internal error is temporary and cannot force legacy restart`() {
        val line = "[VK Auth] LEGACY_ESCALATE_CAPTCHA step=step3 kind=vk_api: error_code=10 Internal server error"
        assertTrue(VkAuthLogPolicy.isTemporaryApiFailure(line))
        assertFalse(VkAuthLogPolicy.shouldEscalateFromLog(line))
        assertTrue(VkAuthLogPolicy.isTemporaryApiFailure("error_code=10 Unknown error, try later"))
        assertFalse(VkAuthLogPolicy.isTemporaryApiFailure("error_code=100 token expired"))
        assertFalse(VkAuthLogPolicy.isTemporaryApiFailure("call not found (error_code=10)"))
    }

    @Test fun `join call not found does not request captcha`() {
        val line =
            "[STREAM 300] [VK Auth] LEGACY_ESCALATE_CAPTCHA — host should switch to legacy captcha " +
                "(step=step5 vchat.joinConversationByLink kind=okcdn_api: error_code=1107 EXTERNAL_API_ERROR : 9000:Call not found)"
        assertFalse(VkAuthLogPolicy.shouldEscalateFromLog(line))
    }

    @Test fun `real captcha and flood still reach the existing host policy`() {
        assertTrue(VkAuthLogPolicy.shouldEscalateFromLog("LEGACY_ESCALATE_CAPTCHA error_code=14 captcha needed"))
        assertTrue(VkAuthLogPolicy.shouldEscalateFromLog("kind=flood error_code=9 Flood control"))
    }

    @Test fun `native prefix resolves only to a complete known hash`() {
        val prefix = VkAuthLogPolicy.cleanHashPrefix("abcdef12...)")
        assertEquals("abcdef12", prefix)
        assertEquals("abcdef123456789hash", VkAuthLogPolicy.resolveGroupHash(7, prefix, listOf("abcdef123456789hash")))
    }

    @Test fun `unknown or ambiguous prefixes are never reported as hashes`() {
        assertNull(VkAuthLogPolicy.resolveGroupHash(7, "unknown1", listOf("abcdef123456789hash")))
        assertNull(VkAuthLogPolicy.resolveGroupHash(7, "abcdef12", listOf("abcdef123456789hash", "abcdef129876543hash")))
    }

    @Test fun `groups without a logged prefix retain the existing slot fallback`() {
        assertEquals("hash-slot-1", VkAuthLogPolicy.resolveGroupHash(4, null, listOf("hash-slot-0", "hash-slot-1")))
    }
}
