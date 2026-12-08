/**
 * Старт программы: временный VPN на время полоски.
 * Вошедший — конфиги, затем туннель снимается, и только потом главный экран.
 * Не вошедший — временный остаётся для экрана входа.
 * Полоска не ждёт дольше 18 с: зависший канал всё равно открывает следующий экран.
 */
const LAUNCH_HANDOFF_DEADLINE_MS = 18_000

export async function runLaunchHandoff(steps: {
  loggedIn: boolean
  startTemporary: () => Promise<boolean>
  pullConfigs: (onProgress: (done: number, total: number) => void) => Promise<void>
  stopTunnel: () => Promise<void>
  waitDown: () => Promise<void>
  onProgress: (value: number) => void
}, opts?: { deadlineMs?: number }): Promise<'main' | 'login'> {
  const deadlineMs = opts?.deadlineMs ?? LAUNCH_HANDOFF_DEADLINE_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const body = runLaunchBody(steps)
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), deadlineMs)
  })
  const winner = await Promise.race([
    body.then((screen) => ({ screen })),
    timeout.then(() => ({ screen: 'timeout' as const })),
  ])
  if (timer) clearTimeout(timer)
  if (winner.screen !== 'timeout') return winner.screen
  await Promise.race([
    (async () => {
      try { await steps.stopTunnel() } catch { /* канал и так не ответил */ }
      try { await steps.waitDown() } catch { /* ignore */ }
    })(),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ])
  steps.onProgress(1)
  return steps.loggedIn ? 'main' : 'login'
}

async function runLaunchBody(steps: {
  loggedIn: boolean
  startTemporary: () => Promise<boolean>
  pullConfigs: (onProgress: (done: number, total: number) => void) => Promise<void>
  stopTunnel: () => Promise<void>
  waitDown: () => Promise<void>
  onProgress: (value: number) => void
}): Promise<'main' | 'login'> {
  steps.onProgress(0.08)
  const up = await steps.startTemporary()
  steps.onProgress(up ? 0.4 : 1)
  if (!steps.loggedIn) return 'login'
  if (up) {
    await steps.pullConfigs((done, total) => {
      const fraction = total > 0 ? done / total : 1
      steps.onProgress(0.4 + fraction * 0.5)
    })
  }
  await steps.stopTunnel()
  await steps.waitDown()
  steps.onProgress(1)
  return 'main'
}
