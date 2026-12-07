package com.silent.vpn.data

import com.silent.vpn.vk.HashParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Два способа получения TURN-кред: VK Teams (основной) и аккаунт VK (запасной, CALL IN). */
class VkAuthModesTest {

    @Test
    fun `teams is the default and the account mode is opt-in`() {
        assertEquals("teams", SilentRepository.VK_CRED_TEAMS)
        assertEquals("vk-account", SilentRepository.VK_CRED_ACCOUNT)
        // Основной путь — слоты Teams; запасной включается только наличием токена и звонка.
        assertEquals(
            listOf("vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6", "vkteams-7"),
            SilentRepository.VK_TEAMS_MAIN_SLOTS,
        )
    }

    @Test
    fun `account call hash is a plain vk join token and parses cleanly`() {
        val link = "https://vk.ru/call/join/AbCd1234_eFgH"
        val hash = HashParser.extract(link)
        assertEquals("AbCd1234_eFgH", hash)
        // Один звонок аккаунта — один хеш для libclient.
        assertEquals(listOf("AbCd1234_eFgH"), HashChannelHelper.hashesForLibclient(listOf(hash!!), 63))
    }

    @Test
    fun `bootstrap and main hash sets do not overlap in teams mode`() {
        val main = SilentRepository.VK_TEAMS_MAIN_SLOTS
        assertFalse(main.contains(SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP))
        assertTrue(main.distinct().size == main.size)
    }
}
