package com.silent.vpn.vk

import com.silent.vpn.data.HashChannelHelper
import com.silent.vpn.data.HashItemDto

/** Локальный набор звонков: 1 bootstrap + 4 основных (без серверного кеша). */
data class VkLocalCallSet(
    val bootstrapHash: String,
    val mainHashes: List<String>,
) {
    fun toServerItems(): List<HashItemDto> =
        mainHashes.mapIndexed { index, hash ->
            HashItemDto(
                hash = hash,
                label = "Сервер #${index + 1}",
                source = SOURCE_DEVICE,
                slot_index = index,
                is_active = true,
                status = "active",
            )
        }

    companion object {
        const val SOURCE_DEVICE = "device"
        const val MAIN_COUNT = 4
        const val TOTAL_COUNT = 1 + MAIN_COUNT
        const val CREATE_DELAY_MS = 380L

        fun fromCreated(rawHashes: List<String>): VkLocalCallSet {
            val unique = HashParser.normalizeList(rawHashes)
            require(unique.size >= TOTAL_COUNT) {
                "нужно $TOTAL_COUNT хешей VK, получено ${unique.size}"
            }
            return VkLocalCallSet(
                bootstrapHash = unique[0],
                mainHashes = unique.drop(1).take(HashChannelHelper.MAX_HASHES),
            )
        }
    }
}
