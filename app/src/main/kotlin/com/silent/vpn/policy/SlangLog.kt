package com.silent.vpn.policy

/**
 * Подмена слов на экране «Лог».
 * Меняются только слова способа подключения, на обычный сетевой сленг.
 * Строка и числа остаются. Обратная подмена читает журнал как был.
 */
object SlangLog {
    fun mask(text: String): String = apply(text, WORDS)

    fun unmask(text: String): String =
        apply(text, WORDS.sortedByDescending { it.second.length }.map { it.second to it.first })

    private fun apply(text: String, pairs: List<Pair<String, String>>): String {
        var out = text
        for ((from, to) in pairs) out = replaceBounded(out, from, to)
        return out
    }

    /** Длинные цепочки раньше коротких, чтобы «VK Teams» не развалилось на «пир» и «магистраль». */
    private val WORDS = listOf(
        "WireGuardTunnel" to "оверлей-служба",
        "vk-auth-mode=teams" to "режим=магистраль",
        "re-bootstrap" to "повтор-разогрева",
        "для bootstrap" to "для разогрева",
        "vk-account" to "пир-аккаунт",
        "olcrtc2" to "контур-2",
        "на этом TURN-сервере" to "на этом реле",
        "GETCONF-ALL-GROUPS" to "пул всех групп",
        "captcha-mode=" to "челлендж=",
        "vk=teams" to "путь=магистраль",
        "TURN-сервере" to "реле",
        "TURN-сервер" to "релей-хост",
        "Bypass TURN" to "обход релея",
        "wg-turn.conf" to "оверлей.conf",
        "VK CALL" to "личный вызов",
        "VK Teams" to "магистраль",
        "sing-box" to "бокс",
        "workers=" to "нитей=",
        "Аккаунт VK" to "личный пир",
        "VK Auth" to "проверка пира",
        "VK Creds" to "доступ пира",
        "VK token" to "токен пира",
        "Device ID:" to "node-id:",
        "CALL IN" to "запасной пир",
        "WRAP: ON" to "фрейм открыт",
        "WireGuard" to "оверлей",
        "Рукопожатие" to "установка сессии",
        "рукопожатие" to "установка сессии",
        "wg-turn" to "оверлей-релей",
        "Bootstrap" to "прогрев",
        "libclient" to "демон",
        "vkteams" to "пиринг",
        "GETCONF" to "пул",
        "hashes=" to "линков=",
        "device-id" to "node-id",
        "Воркеры" to "Потоки",
        "воркеров" to "потоков",
        "воркеры" to "потоки",
        "ВОРКЕР" to "ПОТОК",
        "воркера" to "потока",
        "Воркер" to "Поток",
        "воркер" to "поток",
        "Хешей" to "Линков",
        "хеши" to "линки",
        "звонки" to "вызовы",
        "звонка" to "вызова",
        "звонок" to "вызов",
        "хеша" to "линка",
        "хешу" to "линку",
        "хеше" to "линке",
        "Workers" to "Нити",
        "workers" to "нити",
        "hashes" to "линк-набор",
        "anonym" to "гость",
        "captcha" to "задача",
        "tunnel" to "тракт",
        "cloak" to "сторож",
        "olcrtc" to "контур",
        "hash=" to "линк=",
        "wdtt" to "движок",
        "hash" to "линк-id",
        "turn" to "хоп",
        "vk" to "узел",
        "Капча" to "Челлендж",
        "капчи" to "челленджа",
        "капчу" to "челлендж",
        "КАПЧА" to "ЧЕЛЛЕНДЖ",
        "капча" to "челлендж",
        "Туннель" to "Канал",
        "туннелем" to "каналом",
        "туннеля" to "канала",
        "туннелю" to "каналу",
        "туннеле" to "канале",
        "туннель" to "канал",
        "handshake" to "сверка",
        "bootstrap" to "разогрев",
        "звонков" to "вызовов",
        "хешей" to "линков",
        "Хеш" to "Линк",
        "хеш" to "линк",
        "Teams" to "магистраль",
        "teams" to "аплинк",
        "TURN" to "релей",
        "DTLS" to "хендшейк",
        "dtls" to "хендшейк",
        "WDTT" to "секрет",
        "WRAP" to "фрейм",
        "UDP" to "датаграмма",
        "udp" to "дейтаграмма",
        "(n=" to "(потоков=",
        "n=" to "потоков=",
        "Boot:" to "старт:",
        "Креды" to "Доступ",
        "креды" to "доступ",
        "VK" to "пир",
        "ВК" to "точка",
        "WG" to "иф",
        "wg" to "иф",
    ).sortedByDescending { it.first.length }

    private fun replaceBounded(text: String, from: String, to: String): String {
        if (from.isEmpty()) return text
        val rightOpen = from.last() == '='
        val sb = StringBuilder()
        var i = 0
        while (i < text.length) {
            val j = text.indexOf(from, i)
            if (j < 0) {
                sb.append(text, i, text.length)
                break
            }
            val end = j + from.length
            val beforeOk = j == 0 || !text[j - 1].isLetterOrDigit()
            val afterOk = rightOpen || end == text.length || !text[end].isLetterOrDigit()
            if (beforeOk && afterOk) {
                sb.append(text, i, j)
                sb.append(to)
                i = end
            } else {
                sb.append(text, i, j + 1)
                i = j + 1
            }
        }
        return sb.toString()
    }
}
