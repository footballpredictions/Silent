package com.silent.vpn.policy

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class SlangLogTest {
    @Test
    fun `network slang hides the stack and reads back`() {
        val lines = listOf(
            "[Основной] VK Teams: слотов=6, Потоков=63",
            "[Bootstrap] VK Teams: слотов=1, Потоков=9",
            "[TURN] udp refused",
            "[TURN] Сервер ограничил новые каналы (486). Повтор на этом TURN-сервере не раньше чем через 60 с",
            "[DTLS] Рукопожатие…",
            "[READY] Туннель готов ✓",
            "WireGuard UP ✓ (GETCONF)",
            "WireGuard конфиг из GETCONF-файла",
            "Bootstrap: TURN IP до WireGuard (4)",
            "libclient запущен (n=63)",
            "[КОНФИГ] Сохранён в wg-turn.conf",
            "[ВОРКЕР #1] Конфиг получен",
            "ℹ Воркеры 57/63 — добор каналов",
            "[ГРУППА #1] Квота TURN, воркеры переходят на слот vkteams-7",
            "[ГРУППА #1] Запрос кредов (хеш: vkteams...)",
            "[ГРУППА #1] Креды OK, TURN: 10.0.0.1, 9 воркеров",
            "Main: vpnConnect n=63 hashes=6 vk=teams",
            "Ошибка: хеш не указан",
            "[КАПЧА] Решение капчи…",
            "Нет токена аккаунта VK — войдите через CALL IN",
            "CALL IN: звонков 6",
            "Нет VK-хеша для bootstrap",
            "cloak ready, turn conf wg-turn.conf",
            "no handshake",
            "register: no tunnel key",
            "vpnConnect n=9 hashes=1 vk=vk-account",
            "[olcrtc] sing-box up",
            "без снятия туннеля",
            "перезапуск wdtt",
            "stale anonym token",
            "captcha needed",
        )
        val forbidden = listOf(
            "WireGuard", "TURN", "DTLS", "vkteams", "VK", "Teams", "WG",
            "WDTT", "GETCONF", "хеш", "воркер", "Bootstrap", "libclient",
            "капч", "туннел", "UDP", "udp", "WRAP",
            "workers", "tunnel", "bootstrap", "handshake", "cloak",
            "звон", "vk-account", "olcrtc", "sing-box", "wdtt", "anonym",
            "captcha", "turn", "hash", "dtls",
        )
        lines.forEach { line ->
            val masked = SlangLog.mask(line)
            forbidden.forEach { word ->
                assertFalse("$word still in [$masked]", masked.contains(word, ignoreCase = true))
            }
            assertEquals(line, SlangLog.unmask(masked))
        }
        assertEquals(
            "[Основной] магистраль: слотов=6, Потоков=63",
            SlangLog.mask(lines[0]),
        )
        assertEquals(
            "[релей] Сервер ограничил новые каналы (486). Повтор на этом реле не раньше чем через 60 с",
            SlangLog.mask(lines[3]),
        )
        assertEquals(
            "[хендшейк] установка сессии…",
            SlangLog.mask("[DTLS] Рукопожатие…"),
        )
        assertEquals(
            "[READY] Канал готов ✓",
            SlangLog.mask("[READY] Туннель готов ✓"),
        )
        assertEquals(
            "оверлей UP ✓ (пул)",
            SlangLog.mask("WireGuard UP ✓ (GETCONF)"),
        )
        assertEquals(
            "демон запущен (потоков=63)",
            SlangLog.mask("libclient запущен (n=63)"),
        )
        assertEquals(
            "[ГРУППА #1] Квота релей, потоки переходят на слот пиринг-7",
            SlangLog.mask("[ГРУППА #1] Квота TURN, воркеры переходят на слот vkteams-7"),
        )
        assertEquals(
            "Main: vpnConnect потоков=63 линков=6 путь=магистраль",
            SlangLog.mask("Main: vpnConnect n=63 hashes=6 vk=teams"),
        )
        assertEquals(
            "временный канал включён потоков=9",
            SlangLog.mask("временный канал включён n=9"),
        )
        assertEquals(
            "основной канал нитей=63 линков=6",
            SlangLog.mask("основной канал workers=63 hashes=6"),
        )
        assertEquals(
            "запасной пир: вызовов 6",
            SlangLog.mask("CALL IN: звонков 6"),
        )
        assertEquals(
            "Нет пир-линка для разогрева",
            SlangLog.mask("Нет VK-хеша для bootstrap"),
        )
        assertEquals(
            "vpnConnect потоков=9 линков=1 узел=пир-аккаунт",
            SlangLog.mask("vpnConnect n=9 hashes=1 vk=vk-account"),
        )
        assertEquals("[DTLS] ok", SlangLog.unmask(SlangLog.mask("[dtls] ok")))
        assertEquals("WG show", SlangLog.unmask(SlangLog.mask("wg show")))
    }
}
