/** Exercise the VPN connection view with a real browser and a simulated Hive API. */
const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const hiveUrl = process.env.HIVE_UI_URL || 'http://127.0.0.1:3012/hive'
const checkAt = new Date(Date.now() - 60_000).toISOString()
const initialServers = [
  { id: 'queen', name: 'Улей', slot_label: 'Сервер 1', endpoint: '198.51.100.10|56000|56001', status: 'available', channel: 'HTTPS API', passed: 1, completed: 2, checked_at: checkAt },
  { id: 'west', name: 'Сота Запад', endpoint: '[2001:db8:16:17:18:192:202:808]:56000', status: 'failed', channel: 'ICMP', passed: 0, completed: 2, checked_at: checkAt },
  { id: 'east', name: 'Сота Восток', endpoint: '198.51.100.12:56000', status: 'unchecked', checked_at: null },
]

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } })
      page.setDefaultTimeout(7500)
      const errors = []
      const diagnostics = []
      let servers = initialServers.map(server => ({ ...server }))
      let rejectLoad = true
      let agentReadCount = 0
      let requested = 0
      let phase = 'idle'
      const requestId = 'fixture-check'

      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
      await page.route('**/api/admin/**', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path.endsWith('/vpn-availability')) {
          assert.equal(request.headers().authorization, 'Bearer fixture')
          assert.equal(request.method(), 'GET', 'The admin UI reads agent results')
          agentReadCount += 1
          return rejectLoad ? route.fulfill({ status: 503, json: {} })
            : route.fulfill({ json: { servers } })
        }
        if (path.endsWith('/availability/run')) {
          assert.equal(request.method(), 'POST')
          requested += 1
          if (phase === 'running') return route.fulfill({ status: 409, json: { detail: 'Проверка уже выполняется' } })
          phase = 'queued'
          return route.fulfill({ json: { request_id: requestId, running: true } })
        }
        if (path.endsWith('/availability') && new URL(request.url()).searchParams.has('status_only')) {
          const active = { id: requestId, source: 'manual', state: phase }
          return route.fulfill({ json: {
            running: phase === 'queued' || phase === 'running',
            queued_request_id: phase === 'queued' ? requestId : null,
            run: phase === 'running' ? active : null,
            last_manual_run: phase === 'completed' || phase === 'failed' ? active : null,
          } })
        }
        if (path.includes('/availability')) {
          diagnostics.push(path)
          return route.fulfill({ json: { report: { status: 'ok', summary: 'API TCP доступен' } } })
        }
        return route.fulfill({ json: path.endsWith('/cells') ? [] : {} })
      })
      await page.route(/globalping\.io|check-host\.net|cheburcheck\.ru/i, route => {
        diagnostics.push(route.request().url())
        return route.abort()
      })

      await page.clock.install()
      await page.goto(hiveUrl)
      const pageRefresh = page.getByRole('button', { name: 'Обновить серверы', exact: true })
      await pageRefresh.click()
      assert.equal(requested, 0, 'Refreshing the cards alone must not schedule an external check')
      const caption = page.getByText('Доступность серверов', { exact: true })
      await caption.click()
      const panel = caption.locator('..')
      await panel.getByText('Не удалось загрузить статусы серверов.', { exact: true }).waitFor()
      const list = panel.getByRole('list', { name: 'Подключение из РФ' })
      assert.equal(await list.count(), 0, 'An unavailable API cannot supply a VPN status')
      rejectLoad = false
      await panel.getByRole('button', { name: 'Повторить', exact: true }).click()
      const available = list.getByText('Отвечает из РФ', { exact: true })
      const unchecked = list.getByText('Нет свежей проверки из РФ', { exact: true })
      await available.waitFor()
      assert.equal(await available.count(), 1)
      assert.ok(await list.getByText('Проверка из РФ не прошла', { exact: true }).isVisible())
      assert.ok(await unchecked.isVisible())
      assert.ok(await list.getByText('Сервер 1', { exact: false }).isVisible())
      for (const { name } of initialServers) assert.ok(await list.getByText(name, { exact: true }).isVisible(), name)
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1
        && element.getBoundingClientRect().right <= innerWidth), 'VPN status list overflows')
      assert.equal(await panel.getByText(/Карта замеров|По точкам|Проверить из города|Globalping|Cheburcheck/).count(), 0)

      await panel.getByText(/Автоматические сетевые замеры с российских точек Check-Host/).waitFor()
      assert.ok(await list.getByText('HTTPS API · 1/2', { exact: true }).isVisible())
      assert.ok(await list.getByText('ICMP · 0/2', { exact: true }).isVisible())
      assert.equal(await panel.getByText('Записать результат проверки', { exact: true }).count(), 0)

      await pageRefresh.click()
      await panel.getByText('Проверка в очереди…', { exact: true }).waitFor()
      assert.equal(requested, 1)
      assert.ok(await available.isVisible())
      phase = 'running'
      await page.clock.fastForward(340_000)
      await panel.getByText('Идёт проверка из РФ…', { exact: true }).waitFor()
      assert.equal(requested, 1)
      await pageRefresh.click()
      assert.equal(requested, 1)
      servers[0] = { ...servers[0], status: 'failed', passed: 0 }
      phase = 'completed'
      await page.clock.fastForward(3_000)
      await panel.getByText('Замеры обновлены.', { exact: true }).waitFor()
      assert.equal(await available.count(), 0)

      await panel.getByRole('button', { name: 'Проверить сейчас', exact: true }).click()
      await panel.getByText('Проверка в очереди…', { exact: true }).waitFor()
      phase = 'failed'
      await page.clock.fastForward(3_000)
      await panel.getByText('Проверка завершилась с ошибкой. Показаны предыдущие замеры.', { exact: true }).waitFor()
      assert.equal(requested, 2)

      phase = 'running'
      await panel.getByRole('button', { name: 'Проверить сейчас', exact: true }).click()
      await panel.getByText('Идёт проверка из РФ…', { exact: true }).waitFor()
      assert.equal(requested, 3)
      phase = 'completed'
      await page.clock.fastForward(3_000)
      await panel.getByText('Замеры обновлены.', { exact: true }).waitFor()

      const initialReads = agentReadCount
      servers[0] = { ...servers[0], status: 'available', passed: 1 }
      servers[2] = { ...servers[2], status: 'available', checked_at: checkAt }
      await page.clock.fastForward(21_000)
      await available.nth(1).waitFor()
      assert.equal(await unchecked.count(), 0)
      assert.ok(agentReadCount > initialReads, 'The agent status refreshes without manual input')

      await page.reload()
      await caption.click()
      await available.nth(1).waitFor()
      assert.deepEqual(diagnostics, [], 'The VPN view must not run public or legacy probes')
      assert.deepEqual(errors, [])
      await page.close()
    }
    console.log('PASS: Check-Host refresh, long queue, existing check, failure and automatic updates at 1280/390')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
