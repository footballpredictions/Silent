/** Simulated clock and real Hive UI. No external network probes. */
const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const startedAt = new Date('2026-11-29T10:00:00Z')
const reportAt = '2026-11-29T09:59:00Z'
const finishedAt = '2026-11-29T10:05:40Z'
const settings = { enabled: true, external_enabled: true, interval_sec: 1800, ru_nodes: 3, world_nodes: 2 }
const oldReport = {
  ts: reportAt, status: 'ok', summary: 'Предыдущее измерение', duration_sec: 30, warnings: [],
  verdicts: [], targets: [],
  vantage: { ru_nodes: ['ru1', 'ru3'], requested_ru_nodes: 3, checks: 12 },
}
const newReport = {
  ...oldReport, ts: finishedAt, summary: 'Новый результат', duration_sec: 340,
  targets: [{
    name: 'Улей', host: '198.51.100.1', role: 'queen', status: 'active',
    local: {}, world: {}, peer: {},
    ru: { api_tcp: { total: 1, ok: 1, failed: 0, nodes: [
      { node: 'ru1', ok: true, error_kind: '' }, { node: 'ru3', ok: false, error_kind: 'pending' },
    ] } },
  }],
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    await page.clock.install({ time: startedAt })
    let phase = 'idle'
    await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
    await page.route('**/api/admin/**', async route => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith('/availability/run')) {
        phase = 'scheduled'
        return route.fulfill({ json: { request_id: 'manual-test' } })
      }
      if (!url.pathname.endsWith('/availability')) {
        return route.fulfill({ json: url.pathname.endsWith('/cells') ? [] : {} })
      }
      const run = phase === 'idle' ? undefined : {
        id: phase === 'scheduled' ? 'scheduled-test' : 'manual-test',
        state: ['scheduled', 'running'].includes(phase) ? 'running' : phase,
        source: phase === 'scheduled' ? 'scheduled' : 'manual',
        started_at: startedAt.toISOString(),
        report_ts: phase === 'completed' ? finishedAt : undefined,
      }
      const state = {
        run, running: run?.state === 'running', queued_request_id: phase === 'scheduled' ? 'manual-test' : undefined,
        last_manual_run: ['completed', 'failed'].includes(phase) ? run : undefined,
      }
      return route.fulfill({ json: url.searchParams.has('status_only') ? state : {
        ...state, report: phase === 'completed' ? newReport : oldReport, settings,
      } })
    })
    await page.goto('http://127.0.0.1:3012/hive')
    await page.getByText('Доступность серверов', { exact: true }).click()
    await page.getByText('Предыдущее измерение', { exact: true }).waitFor({ timeout: 3500 })
    await page.getByText('Часть проверок не подтверждена', { exact: true }).waitFor({ timeout: 3500 })
    assert.equal(await page.getByText('Есть успешные замеры из РФ', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Проверить сейчас' }).click()
    await page.getByText('Ручная проверка ждёт окончания текущей.', { exact: true }).waitFor({ timeout: 3500 })
    await page.getByText('Показан предыдущий отчёт.', { exact: true }).waitFor({ timeout: 3500 })
    phase = 'running'
    await page.clock.fastForward(241_000)
    await page.getByText('Проверка идёт уже больше 4 минут.', { exact: true }).waitFor({ timeout: 3500 })
    assert.equal(await page.getByText(/Сервер ещё не сообщил итог/).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Проверяю…' }).isDisabled(), true)

    phase = 'completed'
    await page.clock.fastForward(99_000)
    await page.getByText('Новый результат', { exact: true }).waitFor({ timeout: 3500 })
    await page.getByText('Точек РФ с результатом: 1 из 2 выбранных', { exact: true }).waitFor({ timeout: 3500 })
    assert.equal(await page.getByText('Показан предыдущий отчёт.', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Проверить сейчас' }).isEnabled(), true)

    phase = 'failed'
    await page.reload()
    await page.getByText('Доступность серверов', { exact: true }).click()
    await page.getByText('Последняя проверка завершилась с ошибкой.', { exact: true }).waitFor({ timeout: 3500 })
    await page.getByText('Показан предыдущий отчёт.', { exact: true }).waitFor({ timeout: 3500 })
    assert.equal(await page.getByRole('button', { name: 'Проверить сейчас' }).isEnabled(), true)
    console.log('PASS: manual check kept beyond four minutes, recent results swapped, failed refresh shows previous report')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
