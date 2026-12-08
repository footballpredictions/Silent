/** Лимиты воркеров для PC main / тестов. */
const WORKERS_PER_GROUP = 9
/**
 * Legacy/captcha: boot = 1 группа (без шторма капчи), затем рамп до 27.
 * Иначе full tunnel @9 → YouTube без WDTT-полосы (см. 2026-07-09).
 */
const LEGACY_CAPTCHA_TARGET_WORKERS = 27

/**
 * Авто/ручная капча (vk-auth-mode=legacy) — целевой n после рампа.
 * Teams и CALL IN держат полный n (по умолчанию 63) и стартуют сразу, без рампы.
 * Boot для legacy-капчи — отдельно (=9).
 */
function accountBootWorkers({ isBootstrap, vkAuthMode, hasVkToken, hashCount, workers }) {
  if (isBootstrap) return WORKERS_PER_GROUP
  const target = Math.max(Number(workers) || WORKERS_PER_GROUP, WORKERS_PER_GROUP)
  const mode = String(vkAuthMode || '').trim().toLowerCase()
  if (mode === 'legacy') return WORKERS_PER_GROUP
  if (mode === 'teams' || mode === 'vk-account' || hasVkToken) return target
  const hashes = Math.max(Number(hashCount) || 1, 1)
  return Math.min(Math.max(WORKERS_PER_GROUP, hashes * WORKERS_PER_GROUP), target)
}

function effectiveConnectWorkers({ isBootstrap, vkAuthMode, streamCount }) {
  const n = Math.min(Math.max(Number(streamCount) || WORKERS_PER_GROUP, WORKERS_PER_GROUP), 108)
  if (isBootstrap) return WORKERS_PER_GROUP
  if (String(vkAuthMode || '').trim().toLowerCase() === 'legacy') {
    return Math.min(LEGACY_CAPTCHA_TARGET_WORKERS, n)
  }
  return n
}

module.exports = {
  WORKERS_PER_GROUP,
  LEGACY_CAPTCHA_TARGET_WORKERS,
  accountBootWorkers,
  effectiveConnectWorkers,
}
