package com.silent.vpn.vk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VkLocalCallSetTest {

    @Test
    fun `splits five hashes into bootstrap and four main slots`() {
        val set = VkLocalCallSet.fromCreated(
            listOf(
                "https://vk.ru/call/join/bootHash01",
                "mainHashA1",
                "mainHashB2",
                "mainHashC3",
                "mainHashD4",
            ),
        )
        assertEquals("bootHash01", set.bootstrapHash)
        assertEquals(listOf("mainHashA1", "mainHashB2", "mainHashC3", "mainHashD4"), set.mainHashes)
        assertEquals(4, set.toServerItems().size)
        assertTrue(set.toServerItems().all { it.source == VkLocalCallSet.SOURCE_DEVICE && it.is_active })
        assertEquals("Сервер #1", set.toServerItems()[0].label)
        assertEquals(0, set.toServerItems()[0].slot_index)
        assertEquals(3, set.toServerItems()[3].slot_index)
    }

    @Test
    fun `keeps extra main hashes up to libclient limit`() {
        val set = VkLocalCallSet.fromCreated(
            listOf(
                "bootHash01",
                "mainHashA1",
                "mainHashB2",
                "mainHashC3",
                "mainHashD4",
                "mainHashE5",
                "mainHashF6",
                "mainHashG7",
            ),
        )
        // Six main call slots: the seventh hash is not kept.
        assertEquals(6, set.mainHashes.size)
        assertEquals("mainHashF6", set.mainHashes.last())
    }

    @Test(expected = IllegalArgumentException::class)
    fun `rejects fewer than five unique hashes`() {
        VkLocalCallSet.fromCreated(listOf("hashOne1", "hashTwo2", "hashThr3", "hashFou4"))
    }

    @Test
    fun `dedupes join links before split`() {
        val set = VkLocalCallSet.fromCreated(
            listOf(
                "https://vk.com/call/join/bootHash01",
                "bootHash01",
                "mainHashA1",
                "mainHashB2",
                "mainHashC3",
                "mainHashD4",
            ),
        )
        assertEquals("bootHash01", set.bootstrapHash)
        assertEquals(4, set.mainHashes.size)
    }
}
