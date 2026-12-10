/** Подмена слов на экране журнала. Числа и строка остаются. */
const WORDS = [
  ["WireGuardTunnel", "оверлей-служба"],
  ["vk-auth-mode=teams", "режим=магистраль"],
  ["re-bootstrap", "повтор-разогрева"],
  ["для bootstrap", "для разогрева"],
  ["vk-account", "пир-аккаунт"],
  ["olcrtc2", "контур-2"],
  ["на этом TURN-сервере", "на этом реле"],
  ["GETCONF-ALL-GROUPS", "пул всех групп"],
  ["captcha-mode=", "челлендж="],
  ["vk=teams", "путь=магистраль"],
  ["TURN-сервере", "реле"],
  ["TURN-сервер", "релей-хост"],
  ["Bypass TURN", "обход релея"],
  ["wg-turn.conf", "оверлей.conf"],
  ["VK CALL", "личный вызов"],
  ["VK Teams", "магистраль"],
  ["sing-box", "бокс"],
  ["workers=", "нитей="],
  ["Аккаунт VK", "личный пир"],
  ["VK Auth", "проверка пира"],
  ["VK Creds", "доступ пира"],
  ["VK token", "токен пира"],
  ["Device ID:", "node-id:"],
  ["CALL IN", "запасной пир"],
  ["WRAP: ON", "фрейм открыт"],
  ["WireGuard", "оверлей"],
  ["Рукопожатие", "установка сессии"],
  ["рукопожатие", "установка сессии"],
  ["wg-turn", "оверлей-релей"],
  ["Bootstrap", "прогрев"],
  ["libclient", "демон"],
  ["vkteams", "пиринг"],
  ["GETCONF", "пул"],
  ["hashes=", "линков="],
  ["device-id", "node-id"],
  ["Воркеры", "Потоки"],
  ["воркеров", "потоков"],
  ["воркеры", "потоки"],
  ["ВОРКЕР", "ПОТОК"],
  ["воркера", "потока"],
  ["Воркер", "Поток"],
  ["воркер", "поток"],
  ["Хешей", "Линков"],
  ["хеши", "линки"],
  ["звонки", "вызовы"],
  ["звонка", "вызова"],
  ["звонок", "вызов"],
  ["хеша", "линка"],
  ["хешу", "линку"],
  ["хеше", "линке"],
  ["Workers", "Нити"],
  ["workers", "нити"],
  ["hashes", "линк-набор"],
  ["anonym", "гость"],
  ["captcha", "задача"],
  ["tunnel", "тракт"],
  ["cloak", "сторож"],
  ["olcrtc", "контур"],
  ["hash=", "линк="],
  ["wdtt", "движок"],
  ["hash", "линк-id"],
  ["turn", "хоп"],
  ["vk", "узел"],
  ["Капча", "Челлендж"],
  ["капчи", "челленджа"],
  ["капчу", "челлендж"],
  ["КАПЧА", "ЧЕЛЛЕНДЖ"],
  ["капча", "челлендж"],
  ["Туннель", "Канал"],
  ["туннелем", "каналом"],
  ["туннеля", "канала"],
  ["туннелю", "каналу"],
  ["туннеле", "канале"],
  ["туннель", "канал"],
  ["handshake", "сверка"],
  ["bootstrap", "разогрев"],
  ["звонков", "вызовов"],
  ["хешей", "линков"],
  ["Хеш", "Линк"],
  ["хеш", "линк"],
  ["Teams", "магистраль"],
  ["teams", "аплинк"],
  ["TURN", "релей"],
  ["DTLS", "хендшейк"],
  ["dtls", "хендшейк"],
  ["WDTT", "секрет"],
  ["WRAP", "фрейм"],
  ["UDP", "датаграмма"],
  ["udp", "дейтаграмма"],
  ["(n=", "(потоков="],
  ["n=", "потоков="],
  ["Boot:", "старт:"],
  ["Креды", "Доступ"],
  ["креды", "доступ"],
  ["VK", "пир"],
  ["ВК", "точка"],
  ["WG", "иф"],
  ["wg", "иф"],
].sort((a, b) => b[0].length - a[0].length)

const WORD_CHAR = /[\p{L}\p{N}]/u

function replaceBounded(text, from, to) {
  if (!from) return text
  const rightOpen = from.endsWith("=")
  let out = ""
  let i = 0
  while (i < text.length) {
    const j = text.indexOf(from, i)
    if (j < 0) {
      out += text.slice(i)
      break
    }
    const end = j + from.length
    const beforeOk = j === 0 || !WORD_CHAR.test(text[j - 1])
    const afterOk = rightOpen || end === text.length || !WORD_CHAR.test(text[end])
    if (beforeOk && afterOk) {
      out += text.slice(i, j) + to
      i = end
    } else {
      out += text.slice(i, j + 1)
      i = j + 1
    }
  }
  return out
}

function apply(text, pairs) {
  let out = text
  for (const [from, to] of pairs) out = replaceBounded(out, from, to)
  return out
}

export function maskLog(text) {
  return apply(String(text ?? ""), WORDS)
}

export function unmaskLog(text) {
  const pairs = WORDS.map(([word, slang]) => [slang, word]).sort((a, b) => b[0].length - a[0].length)
  return apply(String(text ?? ""), pairs)
}
