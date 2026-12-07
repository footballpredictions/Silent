package com.silent.vpn.data

import com.silent.vpn.vk.HashParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** VK Teams — единственный путь: слоты звонков вместо хешей и входа в ВК. */
class VkTeamsSlotsTest {

    @Test
    fun `one bootstrap slot and six main slots are distinct`() {
        assertEquals("vkteams", SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP)
        assertEquals(
            listOf("vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6", "vkteams-7"),
            SilentRepository.VK_TEAMS_MAIN_SLOTS,
        )
        val all = listOf(SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP) + SilentRepository.VK_TEAMS_MAIN_SLOTS
        assertEquals(7, all.distinct().size)
        assertEquals(HashChannelHelper.MAX_HASHES, SilentRepository.VK_TEAMS_MAIN_SLOTS.size)
    }

    @Test
    fun `slots pass the hash parser unchanged`() {
        assertEquals("vkteams", HashParser.extract(SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP))
        assertEquals(
            SilentRepository.VK_TEAMS_MAIN_SLOTS,
            HashParser.normalizeList(SilentRepository.VK_TEAMS_MAIN_SLOTS),
        )
    }

    @Test
    fun `slots reach libclient with worker count intact`() {
        val hashes = HashChannelHelper.hashesForLibclient(SilentRepository.VK_TEAMS_MAIN_SLOTS, 63)
        assertEquals(SilentRepository.VK_TEAMS_MAIN_SLOTS, hashes)
        assertEquals(
            listOf(SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP),
            HashChannelHelper.hashesForLibclient(listOf(SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP), 9),
        )
    }

    @Test
    fun `main workers stay within four hashes`() {
        val workers = HashChannelHelper.workersForLibclient(63, SilentRepository.VK_TEAMS_MAIN_SLOTS.size)
        assertEquals(63, workers)
        assertTrue(workers <= HashChannelHelper.maxTotalWorkers(SilentRepository.VK_TEAMS_MAIN_SLOTS.size))
    }
}
