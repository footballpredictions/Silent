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
      let catalogRequests = 0
      let catalogUnavailable = false
      let hasReport = true
      let measurementRequest
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture'))
      await page.route('**/api/admin/**', route => {
        const path = new URL(route.request().url()).pathname
        return route.fulfill({ json: path.endsWith('/availability') ? (hasReport ? { report } : {})
          : path.endsWith('/cells') ? (hasReport ? [] : [{
            id: 'fallback-cell', name: 'Сота без отчёта', public_ip: '198.51.100.4', wdtt_port: 56000,
            status: 'active', max_online: 1000, online_count: 0, assigned_devices: 0,
          }]) : {} })
      })
      await page.route('https://api.globalping.io/v1/**', route => {
        const { pathname } = new URL(route.request().url())
        const location = (city, country, asn) => ({ city, country, asn, network: `Сеть ${asn}` })
        if (pathname.endsWith('/probes')) {
          catalogRequests++
          if (catalogUnavailable) return route.fulfill({ status: 503, json: {} })
          return route.fulfill({ json: [
            { location: location('Novosibirsk', 'RU', 64500) },
            { location: location('Novosibirsk', 'RU', 64501) },
          { location: location('Новосибирск', 'RU', 64502) },
            { location: location('Город провайдера', 'RU', 64504) },
            { location: location('Berlin', 'DE', 64502) },
          ] })
        }
        if (route.request().method() === 'POST') {
          measurementRequest = route.request().postDataJSON()
          assert.equal(route.request().headers().authorization, undefined)
          return route.fulfill({ status: 202, json: { id: 'fixture' } })
        }
        const result = measurementRequest?.type === 'ping'
          ? { status: 'finished', stats: { rcv: 2, total: 3, avg: 43 } }
          : { status: 'finished', statusCode: 200 }
        return route.fulfill({ json: { status: 'finished', results: [
          { probe: location('Novosibirsk', 'RU', 64501), result },
          { probe: location('Moscow', 'RU', 64503), result },
          { probe: location('Novosibirsk', 'DE', 64505), result },
        ] } })
      })
      await page.goto(process.env.HIVE_UI_URL || 'http://127.0.0.1:3012/hive')
      await page.getByText('Доступность серверов', { exact: true }).click()
      await page.getByRole('button', { name: 'Показать детали по узлам и каналам' }).click()
      const details = page.locator('#availability-node-details')
      const tcp = details.getByRole('row').filter({ has: page.getByRole('cell', { name: 'API TCP', exact: true }) })
      const ping = details.getByRole('row').filter({ has: page.getByRole('cell', { name: 'ICMP ping', exact: true }) })
      assert.ok(await tcp.getByText('0/1', { exact: true }).isVisible())
      assert.ok(await ping.getByText('1/1', { exact: true }).isVisible())
      assert.ok(await tcp.getByText('1 из 2 точек с результатом', { exact: true }).isVisible())
      assert.ok(await ping.getByText('1 из 2 точек с результатом', { exact: true }).isVisible())
      const tcpPoints = tcp.getByText('По точкам', { exact: true })
      assert.equal(await tcpPoints.locator('..').getAttribute('open'), null)
      await tcpPoints.click()
      for (const text of ['Москва · AS14576', 'Таймаут', 'Санкт-Петербург · AS207713', 'ожидание']) {
        assert.ok(await tcp.getByText(text, { exact: true }).isVisible())
      }
      assert.ok(await details.getByRole('table').first().evaluate(element => element.scrollWidth <= element.clientWidth + 1))
      assert.equal(await page.getByText('Карта замеров из РФ', { exact: true }).count(), 0)
      assert.equal(await page.getByText('Замеры отчёта', { exact: true }).count(), 0)
      const citySummary = page.locator('summary').filter({ hasText: /^Проверить из города$/ })
      const citySection = citySummary.locator('..')
      assert.equal(await citySection.getAttribute('open'), null)
      assert.equal(catalogRequests, 0)

      await citySummary.click()
      const city = citySection.getByRole('combobox', { name: 'Город запуска' })
      await city.waitFor()
      const options = city.getByRole('option')
      assert.deepEqual((await options.allTextContents()).sort(), ['Город провайдера', 'Новосибирск'])
      const initialCatalogCalls = catalogRequests
      assert.ok(initialCatalogCalls > 0)
      assert.equal(await citySection.getByRole('row').count(), 0)
      assert.equal(await citySection.getByText('0/1', { exact: true }).count(), 0)
      assert.equal(await citySection.getByText('1/1', { exact: true }).count(), 0)

      const externalCheck = citySection.getByRole('link', { name: 'Проверить в Cheburcheck' })
      const server = citySection.getByRole('combobox', { name: 'Сервер', exact: true })
      assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=example.com')
      assert.equal(await externalCheck.getAttribute('rel'), 'noopener noreferrer')
      await server.selectOption('198.51.100.2')
      assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=198.51.100.2')
      if (width === 1280) {
        await page.context().route('https://cheburcheck.ru/**', route => {
          assert.equal(route.request().headers().referer, undefined)
          return route.fulfill({ body: 'Cheburcheck fixture' })
        })
        const [checkTab] = await Promise.all([page.waitForEvent('popup'), externalCheck.click()])
        await checkTab.waitForURL('https://cheburcheck.ru/check?target=198.51.100.2')
        await checkTab.close()
      }
      await server.selectOption('198.51.100.1')
      await city.selectOption('Novosibirsk')
      await citySection.getByRole('combobox', { name: 'Тип ручной проверки' }).selectOption('http')
      await citySection.getByRole('button', { name: 'Запустить проверку' }).click()
      const httpResult = citySection.getByText('HTTP 200', { exact: true })
      await httpResult.waitFor()
      assert.equal(await httpResult.count(), 1)
      assert.ok(await citySection.getByText('Сеть 64501 · AS64501', { exact: true }).isVisible())
      assert.deepEqual(measurementRequest.locations, [{ country: 'RU', city: 'Novosibirsk' }])
      assert.equal(measurementRequest.target, 'example.com')
      assert.equal(measurementRequest.measurementOptions.request.path, '/api/health')
      assert.ok(await citySection.evaluate(element => element.scrollWidth <= element.clientWidth + 1
        && element.getBoundingClientRect().right <= innerWidth))

      catalogUnavailable = true
      await page.reload()
      await page.getByText('Доступность серверов', { exact: true }).click()
      assert.equal(catalogRequests, initialCatalogCalls)
      await citySummary.click()
      await citySection.getByText('Список городов недоступен.', { exact: false }).waitFor()
      const failedCatalogCalls = catalogRequests
      assert.ok(failedCatalogCalls > initialCatalogCalls)
      assert.equal(await city.count(), 0)
      await server.selectOption('198.51.100.2')
      assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=198.51.100.2')
      catalogUnavailable = false
      await citySection.getByRole('button', { name: 'Повторить', exact: true }).click()
      await city.waitFor()
      const retriedCatalogCalls = catalogRequests
      assert.ok(retriedCatalogCalls > failedCatalogCalls)

      hasReport = false
      await page.reload()
      await page.getByText('Доступность серверов', { exact: true }).click()
      await page.getByText('Отчёта пока нет.', { exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Показать детали по узлам и каналам' }).count(), 0)
      assert.equal(catalogRequests, retriedCatalogCalls)
      await citySummary.click()
      await city.selectOption('Novosibirsk')
      assert.equal(await server.inputValue(), '198.51.100.4')
      assert.equal(await externalCheck.getAttribute('href'), 'https://cheburcheck.ru/check?target=198.51.100.4')
      await citySection.getByRole('button', { name: 'Запустить проверку' }).click()
      await citySection.getByText('Ответы 2/3 · 43 мс', { exact: true }).waitFor()
      assert.equal(measurementRequest.target, '198.51.100.4')
      assert.ok(catalogRequests > retriedCatalogCalls)
      assert.deepEqual(errors, [])
      await page.close()
    }
    console.log('PASS: node details and independent city checks, exact location, catalog recovery on desktop/mobile')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
