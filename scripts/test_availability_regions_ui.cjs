const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const point = (node, city, asn, error_kind = '') => ({
  node, city, asn, country: 'ru', ok: !error_kind, error_kind, detail: '',
  latency_ms: error_kind ? null : 35,
})
const moscow = point('ru1', 'Moscow', 'AS14576')
const petersburg = point('ru3', 'Saint Petersburg', 'AS207713', 'pending')
const observation = (ok, failed, nodes, error_kinds = {}) => ({
  ok, failed, total: ok + failed, nodes, error_kinds, median_latency_ms: ok ? 35 : null,
})
const report = {
  ts: '2026-11-29T12:00:00+00:00', status: 'unknown', duration_sec: 18, summary: 'Проверка',
  warnings: [], verdicts: [],
  vantage: { ru_nodes: ['ru1', 'ru3'], requested_ru_nodes: 3, checks: 2 },
  targets: [{
    name: 'Улей', host: '198.51.100.1', domain: 'example.com', role: 'queen', local: {}, world: {}, peer: {},
    ru: {
      api_tcp: observation(0, 1, [point('ru1', 'Moscow', 'AS14576', 'timeout'), petersburg], { timeout: 1 }),
      ping: observation(1, 0, [moscow, { ...petersburg, error_kind: 'not_accepted' }]),
      tls_no_sni: observation(0, 1, [point('ru1', 'Moscow', 'AS14576', 'http')], { http: 1 }),
    },
  }, {
    name: 'Сота без домена', host: '198.51.100.2', role: 'cell', local: {}, world: {}, peer: {}, ru: {},
  }],
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 950 } })
      const errors = []
      let request
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
      await page.route('**/api/admin/**', route => {
        const path = new URL(route.request().url()).pathname
        return route.fulfill({ json: path.endsWith('/availability') ? { report }
          : path.endsWith('/cells') ? [] : {} })
      })
      await page.route('https://api.globalping.io/v1/**', route => {
        const { pathname } = new URL(route.request().url())
        const location = (city, country, asn) => ({ city, country, asn, network: `Сеть ${asn}` })
        if (pathname.endsWith('/probes')) return route.fulfill({ json: [
          { location: location('Novosibirsk', 'RU', 64500) },
          { location: location('Novosibirsk', 'RU', 64501) },
          { location: { ...location('Город провайдера', 'RU', 64504), latitude: 57, longitude: 118 } },
          { location: location('Berlin', 'DE', 64502) },
        ] })
        if (route.request().method() === 'POST') {
          request = route.request().postDataJSON()
          assert.equal(route.request().headers().authorization, undefined)
          return route.fulfill({ status: 202, json: { id: 'fixture' } })
        }
        const result = { status: 'finished', statusCode: 200 }
        return route.fulfill({ json: { status: 'finished', results: [
          { probe: location('Novosibirsk', 'RU', 64501), result },
          { probe: location('Moscow', 'RU', 64503), result },
        ] } })
      })
      await page.goto('http://127.0.0.1:3012/hive')
      await page.getByText('Доступность серверов', { exact: true }).click()
      await page.getByRole('button', { name: 'Показать детали по узлам и каналам' }).click()
      const details = page.locator('#availability-node-details')
      const tcp = details.getByRole('row').filter({ has: page.getByRole('cell', { name: 'API TCP', exact: true }) })
      const ping = details.getByRole('row').filter({ has: page.getByRole('cell', { name: 'ICMP ping', exact: true }) })
      assert.ok(await tcp.getByText('0/1', { exact: true }).isVisible())
      assert.ok(await ping.getByText('1/1', { exact: true }).isVisible())
      assert.ok(await tcp.getByText('1 из 2 точек с результатом', { exact: true }).isVisible())
      assert.ok(await ping.getByText('1 из 2 точек с результатом', { exact: true }).isVisible())
      await page.getByText('Карта замеров из РФ', { exact: true }).click({ timeout: 3500 })
      const map = page.getByRole('region', { name: 'Карта замеров из РФ' })
      await map.getByRole('button', { name: 'Москва на карте' }).click()
      assert.ok(await map.getByText('1 ошибка из 2 замеров', { exact: true }).isVisible())
      await map.getByRole('combobox', { name: 'Канал на карте' }).selectOption('api_tcp')
      assert.ok(await map.getByText('1 ошибка из 1 замера', { exact: true }).isVisible())
      await map.getByRole('button', { name: 'Санкт-Петербург на карте' }).click()
      assert.ok(await map.getByText('Замеры не завершены', { exact: true }).isVisible())
      assert.ok(await map.getByText('Ожидание результата', { exact: true }).isVisible())
      assert.ok(await map.evaluate(element => element.getBoundingClientRect().right <= innerWidth))
      assert.deepEqual(errors, [])
      if (process.env.SILENT_MAP_SHOTS) {
        await map.getByRole('button', { name: 'Москва на карте' }).click()
        await map.locator('..').screenshot({ path: `.playwright-mcp/regional-measurements-${width}.png` })
      }
      if (width === 1280) {
        await map.getByRole('button', { name: 'Доступные города · 2' }).click({ timeout: 3500 })
        assert.ok(await map.getByRole('button', { name: 'Город провайдера на карте' }).isVisible())
        await map.getByRole('button', { name: 'Новосибирск на карте' }).click()
        assert.equal(await map.getByRole('button', { name: 'Берлин на карте' }).count(), 0)
        const city = map.getByRole('combobox', { name: 'Город запуска' })
        assert.equal(await city.inputValue(), 'Novosibirsk')
        assert.equal(await city.locator('option').count(), 2)
        const externalCheck = map.getByRole('link', { name: 'Проверить в Cheburcheck' })
        assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=example.com')
        assert.equal(await externalCheck.getAttribute('rel'), 'noopener noreferrer')
        await map.getByRole('combobox', { name: 'Сервер', exact: true }).selectOption('198.51.100.2')
        assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=198.51.100.2')
        await page.context().route('https://cheburcheck.ru/**', route => {
          assert.equal(route.request().headers().referer, undefined)
          return route.fulfill({ body: 'Cheburcheck fixture' })
        })
        const [checkTab] = await Promise.all([page.waitForEvent('popup'), externalCheck.click()])
        await checkTab.waitForURL('https://cheburcheck.ru/check?target=198.51.100.2')
        await checkTab.close()
        await map.getByRole('combobox', { name: 'Сервер', exact: true }).selectOption('198.51.100.1')
        await map.getByRole('combobox', { name: 'Тип ручной проверки' }).selectOption('http')
        await map.getByRole('button', { name: 'Запустить проверку' }).click()
        await map.getByText('HTTP 200', { exact: true }).waitFor()
        assert.deepEqual(request.locations, [{ country: 'RU', city: 'Novosibirsk' }])
        assert.equal(request.target, 'example.com')
        assert.equal(request.measurementOptions.request.path, '/api/health')
        assert.equal(await map.getByText('Сеть 64503', { exact: false }).count(), 0)
        const sources = [
          moscow, petersburg,
          point('ru4', 'Novosibirsk', 'AS64500'),
          point('ru5', 'Город без координат', 'AS64501'),
        ]
        const expanded = {
          ...report,
          targets: [{
            ...report.targets[0],
            ru: { ping: observation(3, 0, sources) },
          }],
        }
        await page.route('**/api/admin/hive/availability', route => route.fulfill({ json: { report: expanded } }))
        await page.reload()
        await page.getByText('Доступность серверов', { exact: true }).click()
        await page.getByText('Карта замеров из РФ', { exact: true }).click()
        await map.getByRole('button', { name: 'Новосибирск на карте' }).click()
        assert.ok(await map.getByText('AS64500', { exact: false }).isVisible())
        await map.getByRole('button', { name: /Город без координат/ }).click()
        assert.ok(await map.getByText('AS64501', { exact: false }).isVisible())
        assert.equal(await map.getByRole('button', { name: 'Город без координат на карте' }).count(), 0)
      } else {
        await page.route('https://api.globalping.io/v1/probes', route => route.fulfill({ status: 503, json: {} }))
        await page.reload()
        await page.getByText('Доступность серверов', { exact: true }).click()
        await page.getByText('Карта замеров из РФ', { exact: true }).click()
        await map.getByText('Проверить из города', { exact: true }).click()
        await map.getByText('Список городов недоступен.', { exact: false }).waitFor()
        assert.equal(await map.getByRole('link', { name: 'Проверить в Cheburcheck' }).getAttribute('href'),
          'https://cheburcheck.ru/check?target=example.com')
      }
      await page.close()
    }
    console.log('PASS: regional map and 0/1, 1/1 semantics at desktop/mobile widths')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
