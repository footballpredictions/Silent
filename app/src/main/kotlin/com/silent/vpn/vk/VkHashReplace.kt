package com.silent.vpn.vk

import com.silent.vpn.data.HashItemDto

/** Подмена локальных хешей: новые слоты полностью вытесняют старые, bootstrap — только свежий. */
object VkHashReplace {
    fun hashesForBootstrap(localBootstrap: String?, configHashes: List<String>): List<String> {
        val boot = HashParser.extract(localBootstrap.orEmpty())
        if (boot != null) return listOf(boot)
        return HashParser.normalizeList(configHashes)
    }

    fun replaceItems(next: List<HashItemDto>): List<HashItemDto> = next
}
