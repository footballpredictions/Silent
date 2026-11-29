/** Exercise the VPN connection view with a real browser and a simulated Hive API. */
const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const hiveUrl = process.env.HIVE_UI_URL || 'http://127.0.0.1:3012/hive'
const checkAt = new Date(Date.now() - 60_000).toISOString()
const initialServers = [
  { id: 'queen', name: 'Улей', slot_label: 'Сервер 1', endpoint: '198.51.100.10|56000|56001', status: 'available', checked_at: checkAt },
  { id: 'west', name: 'Сота Запад', endpoint: '[2001:db8:16:17:18:192:202:808]:56000', status: 'failed', checked_at: checkAt },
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
      const submissions = []
      let servers = initialServers.map(server => ({ ...server }))
      let rejectLoad = true
      let rejectSave = true
      let rotateOnSave = false

      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
      await page.route('**/api/admin/**', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path.endsWith('/vpn-availability')) {
          assert.equal(request.headers().authorization, 'Bearer fixture')
          if (request.method() === 'GET') return rejectLoad
            ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { servers } })
          assert.equal(request.method(), 'POST')
          const payload = request.postDataJSON()
          submissions.push(payload)
          if (rejectSave) return route.fulfill({ status: 503, json: { detail: 'Временно недоступно' } })
          if (rotateOnSave) {
            servers = servers.map(item => item.id === 'west'
              ? { ...item, endpoint: '[2001:db8::2]:56000', status: 'unchecked', checked_at: null } : item)
            rotateOnSave = false
          }

          const server = servers.find(row => row.id === payload.server_id && row.endpoint === payload.endpoint)
          if (!server) return route.fulfill({ status: 409, json: {} })
          server.status = payload.result
          server.checked_at = new Date().toISOString()
          return route.fulfill({ json: { server } })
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

      await page.goto(hiveUrl)
      const caption = page.getByText('Доступность серверов', { exact: true })
      await caption.click()
      const panel = caption.locator('..')
      await panel.getByText('Не удалось загрузить статусы серверов.', { exact: true }).waitFor()
      const list = panel.getByRole('list', { name: 'Подключение из РФ' })
      assert.equal(await list.count(), 0, 'An unavailable API cannot supply a VPN status')
      rejectLoad = false
      await panel.getByRole('button', { name: 'Повторить', exact: true }).click()
      const available = list.getByText('Доступен из РФ', { exact: true })
      const unchecked = list.getByText('Нет свежей проверки из РФ', { exact: true })
      await available.waitFor()
      assert.equal(await available.count(), 1)
      assert.ok(await list.getByText('Проверка из РФ не прошла', { exact: true }).isVisible())
      assert.ok(await unchecked.isVisible())
      assert.ok(await list.getByText('Сервер 1', { exact: false }).isVisible())
      for (const { name } of initialServers) assert.ok(await list.getByText(name, { exact: true }).isVisible(), name)
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1
        && element.getBoundingClientRect().right <= innerWidth), 'VPN status list overflows')
      assert.equal(await panel.getByText(/Карта замеров|По точкам|Проверить из города|Check-Host|Globalping|Cheburcheck/).count(), 0)

      await panel.getByText('Записать результат проверки', { exact: true }).click()
      const server = panel.getByRole('combobox', { name: /^Сервер/ })
      const result = panel.getByRole('combobox', { name: /^Результат/ })
      const save = panel.getByRole('button', { name: 'Сохранить результат', exact: true })
      assert.equal(await server.getByRole('option', { name: 'Сервер 1', exact: true }).getAttribute('value'), 'queen')
      await server.selectOption('east')
      assert.equal(await save.isEnabled(), false, 'An outcome must be deliberately selected')
      assert.deepEqual(submissions, [])
      await result.selectOption('available')
      await save.click()
      await panel.getByText(/Не удалось сохранить|Временно недоступно/).waitFor()
      assert.ok(await unchecked.isVisible())
      assert.equal(await available.count(), 1)
      assert.equal(await save.isEnabled(), true, 'A failed save should be retryable')

      rejectSave = false
      await save.click()
      await available.nth(1).waitFor()
      assert.equal(await unchecked.count(), 0)
      const expected = { server_id: 'east', endpoint: initialServers[2].endpoint, result: 'available' }
      assert.deepEqual(submissions, [expected, expected])

      await server.selectOption('west')
      await result.selectOption('available')
      rotateOnSave = true
      await save.click()
      await panel.getByText(/Сервер изменился.*Повторите проверку/).waitFor()
      assert.equal(await save.isEnabled(), false, 'A stale endpoint must require a new explicit check')
      await unchecked.waitFor()
      assert.deepEqual(submissions[2], { server_id: 'west', endpoint: initialServers[1].endpoint, result: 'available' })

      await page.reload()
      await caption.click()
      await available.nth(1).waitFor()
      assert.deepEqual(diagnostics, [], 'The VPN view must not run public or legacy probes')
      assert.deepEqual(errors, [])
      await page.close()
    }
    console.log('PASS: VPN connection status, manual recording/retry, no legacy probes, 1280/390')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
