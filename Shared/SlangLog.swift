import Foundation

/// Подмена слов на экране журнала. Числа и строка остаются.
enum SlangLog {
    static func mask(_ text: String) -> String {
        apply(text, pairs: words)
    }

    static func unmask(_ text: String) -> String {
        let pairs = words.enumerated().sorted { lhs, rhs in
            if lhs.element.slang.count != rhs.element.slang.count {
                return lhs.element.slang.count > rhs.element.slang.count
            }
            return lhs.offset < rhs.offset
        }.map { ($0.element.slang, $0.element.word) }
        return apply(text, pairs: pairs)
    }

    private static let words: [(word: String, slang: String)] = {
        let raw: [(String, String)] = [
        ("WireGuardTunnel", "оверлей-служба"),
        ("vk-auth-mode=teams", "режим=магистраль"),
        ("re-bootstrap", "повтор-разогрева"),
        ("для bootstrap", "для разогрева"),
        ("vk-account", "пир-аккаунт"),
        ("olcrtc2", "контур-2"),
        ("на этом TURN-сервере", "на этом реле"),
        ("GETCONF-ALL-GROUPS", "пул всех групп"),
        ("captcha-mode=", "челлендж="),
        ("vk=teams", "путь=магистраль"),
        ("TURN-сервере", "реле"),
        ("TURN-сервер", "релей-хост"),
        ("Bypass TURN", "обход релея"),
        ("wg-turn.conf", "оверлей.conf"),
        ("VK CALL", "личный вызов"),
        ("VK Teams", "магистраль"),
        ("sing-box", "бокс"),
        ("workers=", "нитей="),
        ("Аккаунт VK", "личный пир"),
        ("VK Auth", "проверка пира"),
        ("VK Creds", "доступ пира"),
        ("VK token", "токен пира"),
        ("Device ID:", "node-id:"),
        ("CALL IN", "запасной пир"),
        ("WRAP: ON", "фрейм открыт"),
        ("запрос свежего рукопожатия", "запрос новой установки сессии"),
        ("новое рукопожатие", "новая установка сессии"),
        ("WireGuard", "оверлей"),
        ("Рукопожатие", "установка сессии"),
        ("рукопожатие", "установка сессии"),
        ("wg-turn", "оверлей-релей"),
        ("Bootstrap", "прогрев"),
        ("libclient", "демон"),
        ("vkteams", "пиринг"),
        ("GETCONF", "пул"),
        ("hashes=", "линков="),
        ("device-id", "node-id"),
        ("Воркеры", "Потоки"),
        ("воркеров", "потоков"),
        ("воркеры", "потоки"),
        ("ВОРКЕР", "ПОТОК"),
        ("воркера", "потока"),
        ("Воркер", "Поток"),
        ("воркер", "поток"),
        ("Хешей", "Линков"),
        ("хеши", "линки"),
        ("звонки", "вызовы"),
        ("звонка", "вызова"),
        ("звонок", "вызов"),
        ("хеша", "линка"),
        ("хешу", "линку"),
        ("хеше", "линке"),
        ("Workers", "Нити"),
        ("workers", "нити"),
        ("hashes", "линк-набор"),
        ("anonym", "гость"),
        ("captcha", "задача"),
        ("tunnel", "тракт"),
        ("cloak", "сторож"),
        ("olcrtc", "контур"),
        ("hash=", "линк="),
        ("wdtt", "движок"),
        ("hash", "линк-id"),
        ("turn", "хоп"),
        ("vk", "узел"),
        ("Капча", "Челлендж"),
        ("капчи", "челленджа"),
        ("капчу", "челлендж"),
        ("КАПЧА", "ЧЕЛЛЕНДЖ"),
        ("капча", "челлендж"),
        ("Туннель", "Канал"),
        ("туннелем", "каналом"),
        ("туннеля", "канала"),
        ("туннелю", "каналу"),
        ("туннеле", "канале"),
        ("туннель", "канал"),
        ("handshake", "сверка"),
        ("bootstrap", "разогрев"),
        ("звонков", "вызовов"),
        ("хешей", "линков"),
        ("Хеш", "Линк"),
        ("хеш", "линк"),
        ("Teams", "магистраль"),
        ("teams", "аплинк"),
        ("TURN", "релей"),
        ("DTLS", "хендшейк"),
        ("dtls", "хендшейк"),
        ("WDTT", "секрет"),
        ("WRAP", "фрейм"),
        ("UDP", "датаграмма"),
        ("udp", "дейтаграмма"),
        ("(n=", "(потоков="),
        ("n=", "потоков="),
        ("Boot:", "старт:"),
        ("Креды", "Доступ"),
        ("креды", "доступ"),
        ("VK", "пир"),
        ("ВК", "точка"),
        ("WG", "иф"),
        ("wg", "иф"),
        ]
        return raw.enumerated().sorted { lhs, rhs in
            if lhs.element.0.count != rhs.element.0.count { return lhs.element.0.count > rhs.element.0.count }
            return lhs.offset < rhs.offset
        }.map { (word: $0.element.0, slang: $0.element.1) }
    }()

    private static func apply(_ text: String, pairs: [(String, String)]) -> String {
        pairs.reduce(text) { replaceBounded($0, from: $1.0, to: $1.1) }
    }

    private static func isWord(_ ch: Character) -> Bool {
        ch.isLetter || ch.isNumber
    }

    private static func replaceBounded(_ text: String, from: String, to: String) -> String {
        if from.isEmpty { return text }
        let rightOpen = from.last == "="
        var out = ""
        var i = text.startIndex
        while i < text.endIndex {
            guard let range = text.range(of: from, range: i..<text.endIndex) else {
                out.append(contentsOf: text[i...])
                break
            }
            let end = range.upperBound
            let beforeOk = range.lowerBound == text.startIndex || !isWord(text[text.index(before: range.lowerBound)])
            let afterOk = rightOpen || end == text.endIndex || !isWord(text[end])
            if beforeOk && afterOk {
                out.append(contentsOf: text[i..<range.lowerBound])
                out.append(to)
                i = end
            } else {
                let next = text.index(after: range.lowerBound)
                out.append(contentsOf: text[i..<next])
                i = next
            }
        }
        return out
    }
}
