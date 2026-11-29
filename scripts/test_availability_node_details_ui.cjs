/** Compare raw observations with the expanded node details on desktop and mobile. */
const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const probe = (ok, detail, latency_ms = null, inconclusive = false) => ({
  ok, detail, latency_ms, inconclusive, error_kind: ok ? '' : 'timeout',
})
const vantage = (ok, failed, median_latency_ms, nodes = [], error_kinds = {}) => ({
  ok, failed, total: ok + failed, median_latency_ms, nodes, error_kinds,
})
const verdict = (target, channel, kind, title) => ({
  target, channel, kind, title, host: '', summary: '', severity: 'warning', confidence: 0.7,
  evidence: [], fixes: [], commands: [],
})
const report = {
  ts: '2026-11-29T12:00:00+00:00',
  status: 'unknown', summary: 'Не все точки вернули измерения', duration_sec: 18,
  warnings: [],
  verdicts: [
    verdict('Улей', 'ping', 'probe_unconfirmed', 'Связность не подтверждена'),
    verdict('Сота 1', 'queen_api', 'probe_unconfirmed', 'Проверка с соты не подтверждена'),
  ],
  vantage: { ru_nodes: ['ru1', 'ru2', 'ru3'], requested_ru_nodes: 3, checks: 4 },
  targets: [
    {
      name: 'Улей', host: '198.51.100.1', role: 'queen', status: 'active', online_count: 8,
      local: {
        api_tcp: probe(true, 'connect', 0),
        wdtt_udp: probe(true, 'UDP без ответа', null, true),
        ping: probe(false, 'Нет ICMP-ответа'),
        tls_no_sni: probe(false, 'Контроль без имени не прошёл'),
      },
      ru: {
        api_tcp: vantage(0, 0, null, [
          { node: 'ru1', ok: false, error_kind: 'pending' }, { node: 'ru2', ok: false, error_kind: 'probe_error' },
          { node: 'ru3', ok: false, error_kind: 'not_accepted' },
        ], { pending: 1, probe_error: 1 }),
        ping: vantage(0, 2, null, [], { timeout: 2 }),
      },
      world: {
        api_tcp: vantage(1, 1, 28, [], { timeout: 1 }),
        dns: vantage(1, 0, 15),
        tls_no_sni: vantage(0, 1, null, [], { http: 1 }),
      },
      peer: {},
    },
    {
      name: 'Сота 1', host: '198.51.100.2', role: 'cell', status: 'draining', online_count: 0,
      local: { agent_tcp: probe(true, 'служебный порт', 12) }, ru: {}, world: {},
      peer: {
        queen_api: probe(false, 'Нет TCP-ответа от Улья'),
        queen_wdtt: probe(true, 'Нет ответа UDP', null, true),
      },
    },
  ],
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 840 } })
      const errors = []
      let settings = { ru_nodes: 3, interval_sec: 1800, enabled: true, external_enabled: true }
      let running = false
      let currentReport = width === 1280 ? report
        : { ...report, vantage: { ...report.vantage, requested_ru_nodes: undefined } }
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
      await page.route('**/api/admin/**', route => {
        const url = new URL(route.request().url())
        const path = url.pathname
        if (path.endsWith('/availability/settings') && route.request().method() === 'PUT') {
          settings = { ...settings, ...route.request().postDataJSON() }
          running = true
          return route.fulfill({ json: { settings, refresh_queued: true } })
        }
        const state = { running, run: { state: 'completed', report_ts: currentReport.ts } }
        const availability = url.searchParams.has('status_only') ? state : { ...state, report: currentReport, settings }
        return route.fulfill({ json: path.endsWith('/availability') ? availability
          : path.endsWith('/cells') ? [] : {} })
      })
      await page.goto('http://127.0.0.1:3012/hive')
      await page.getByText('Доступность серверов', { exact: true }).click()
      await page.getByText('Выводы по доступности: 2', { exact: true }).waitFor({ timeout: 3500 })
      assert.ok(await page.getByText('Замеров с ошибкой: 5', { exact: true }).isVisible())
      assert.ok(await page.getByText('Со стороны Улья: 1 · Из РФ: 2 · Вне РФ: 1 · С сот: 1', { exact: true }).isVisible())
      await page.getByRole('button', { name: 'Показать детали по узлам и каналам' }).click()

      const dns = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'DNS', exact: true }) })
      assert.equal(await dns.count(), 1, 'World-only observations must have a row')
      assert.ok(await dns.getByText('15 мс', { exact: true }).isVisible())
      const tcp = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'API TCP', exact: true }) })
      const control = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'HTTPS по IP (контроль)', exact: true }) })
      assert.ok(await control.getByText('timeout', { exact: true }).isVisible())
      assert.equal(await control.locator('.text-red-400').count(), 0, 'Diagnostic control should stay neutral')
      for (const text of ['0 мс', '28 мс', 'Нет результата', '0 из 3 точек с результатом', 'ожидание ×1', 'сбой измерителя ×1', 'не назначено ×1', 'Вне РФ: timeout×1']) {
        assert.ok(await tcp.getByText(text, { exact: true }).isVisible(), text)
      }
      assert.equal(await tcp.getByText('не назначено ×1', { exact: true }).getAttribute('title'), 'ru3')
      assert.equal(await tcp.getByText(/Из РФ: (pending|probe_error)/).count(), 0)
      assert.ok(await page.getByText('С этой соты до Улья', { exact: true }).isVisible())
      assert.ok(await page.getByText('Нет TCP-ответа от Улья', { exact: true }).isVisible())
      assert.equal(await page.getByText('queen_api', { exact: true }).count(), 0)
      assert.equal(await page.getByText(/норма UDP/i).count(), 0)
      assert.ok(await page.getByText('Онлайн на момент проверки: 8', { exact: true }).isVisible())
      const details = page.locator('#availability-node-details')
      assert.ok(await details.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth))
      const collapse = page.getByRole('button', { name: 'Скрыть детали по узлам и каналам' })
      assert.equal(await collapse.getAttribute('aria-expanded'), 'true')
      await collapse.click()
      assert.equal(await details.count(), 0)
      if (width === 1280) {
        await page.getByText('Настройки проверки', { exact: true }).click()
        const limit = page.getByRole('combobox', { name: 'Лимит точек РФ' })
        await Promise.all([
          page.waitForResponse(response => response.url().endsWith('/availability') && running, { timeout: 3500 }),
          limit.selectOption('6', { timeout: 3500 }),
        ])
        await page.getByText('Показан предыдущий отчёт.', { exact: true }).waitFor({ timeout: 3500 })
        assert.ok(await page.getByText(/точки РФ: 3 из 3 запрошенных/).isVisible())
        currentReport = {
          ...report,
          ts: '2026-11-29T12:02:00+00:00',
          vantage: { ...report.vantage, requested_ru_nodes: 6 },
        }
        running = false
        await page.getByText(/точки РФ: 3 из 6 запрошенных/).waitFor({ timeout: 7000 })
        assert.ok(await page.getByRole('button', { name: 'Проверить сейчас' }).isEnabled())
      } else {
        assert.ok(await page.getByText(/точки РФ: выбрано 3/).isVisible())
      }
      assert.deepEqual(errors, [])
      await page.close()
    }
    console.log('PASS: node details preserve observation source, failures, transport scope and latency on desktop/mobile')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
