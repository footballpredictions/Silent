package com.silent.vpn.vk

import com.silent.vpn.data.HashItemDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VkHashReplaceTest {

    @Test
    fun `bootstrap uses only the new local hash and drops leftover config hashes`() {
        val got = VkHashReplace.hashesForBootstrap(
            localBootstrap = "https://vk.ru/call/join/newBoot01",
            configHashes = listOf("oldHiveHash1", "oldHiveHash2", "newBoot01"),
        )
        assertEquals(listOf("newBoot01"), got)
    }

    @Test
    fun `device set keeps only the new main slots`() {
        val previous = listOf(
            HashItemDto(
                hash = "oldSlotAaa1",
                label = "Сервер #1",
                source = "server",
                slot_index = 0,
                is_active = true,
                status = "active",
            ),
        )
        val next = VkLocalCallSet.fromCreated(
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
        ).toServerItems()
        val replaced = VkHashReplace.replaceItems(next)
        assertTrue(replaced.none { item -> previous.any { it.hash == item.hash } })
        // Six main call slots: the seventh hash is not kept.
        assertEquals(
            listOf(
                "mainHashA1",
                "mainHashB2",
                "mainHashC3",
                "mainHashD4",
                "mainHashE5",
                "mainHashF6",
            ),
            replaced.map { it.hash },
        )
    }
}
