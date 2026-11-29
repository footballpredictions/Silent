/** Verify the number of cards per row and overflow inside an expanded card. */
const assert = require('node:assert/strict')
const { chromium } = require('../admin-ui/node_modules/playwright')

const cells = Array.from({ length: 7 }, (_, i) => ({
  id: `node-${i}`,
  name: i === 0 ? 'Улей' : i === 1 ? 'Сота ' + 'ДлинноеНазвание'.repeat(8) : `Сота ${i}`,
  is_queen: i === 0,
  public_ip: i === 1 ? '2001:db8:1234:5678:abcd:ef01:2345:6789' : `198.51.100.${i + 1}`,
  wdtt_port: 56000,
  status: 'active',
  max_online: 1000,
  online_count: 999,
  assigned_devices: 1200,
  has_ssh_password: i !== 0,
  profiles: { ai: i === 1, gaming: i === 1, wg_mtu: 1420, revision: 0, state: 'ready' },
  load: {
    cpu_percent: 99.9, memory_percent: 99.9, network_util_percent: 99.9,
    network_mbps_rx: 1000, network_mbps_tx: 1000, network_link_capacity_mbps: 10000,
    cpu_cores: 32, memory_total_gb: 64, wg_peers_total: 999,
  },
}))
const egress = {
  cell_ip: cells[1].public_ip,
  ptr: 'node.example.test',
  geo: { country: 'Россия', city: 'Нижний Новгород', asn: 'AS64496 Example Network' },
  local: { resolvers: ['2001:db8:1111:2222:3333:4444:5555:6666', '9.9.9.9'] },
  services: [{ name: 'openai_api', url: 'https://example.test', status: 200, latency_ms: 100, ok: true }],
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => localStorage.setItem('admin_token', 'fixture-token'))
    await page.route('**/api/admin/**', route => {
      const path = new URL(route.request().url()).pathname
      const json = path === '/api/admin/hive/cells' ? cells
        : path.endsWith('/egress-check') ? egress
          : path.endsWith('/sessions') ? { sessions: [] } : {}
      return route.fulfill({ json })
    })
    await page.goto(process.env.HIVE_UI_URL || 'http://127.0.0.1:3012/hive')
    const cards = page.getByRole('article')
    await cards.nth(6).waitFor()

    async function checkLayout(width, columns) {
      await page.setViewportSize({ width, height: 900 })
      const geometry = await cards.evaluateAll(articles => {
        const first = articles[0].getBoundingClientRect()
        return {
          columns: articles.filter(card => Math.abs(card.getBoundingClientRect().top - first.top) < 1).length,
          overflow: articles.some(card => card.scrollWidth > card.clientWidth + 1 || card.getBoundingClientRect().right > window.innerWidth),
        }
      })
      assert.deepEqual(geometry, { columns, overflow: false }, `${width}px`)
    }

    for (const [width, columns] of [[1440, 3], [1280, 3], [1024, 2], [768, 1], [320, 1]]) {
      await checkLayout(width, columns)
    }
    const card = cards.nth(1)
    await card.getByText('Настройки и характеристики', { exact: true }).click()
    await card.getByRole('button', { name: 'Проверить IP' }).click()
    await card.getByText('Резолвер ноды', { exact: true }).waitFor()
    assert.ok(await card.getByRole('button', { name: 'Не принимать новых' }).isEnabled())
    for (const [width, columns] of [[320, 1], [1024, 2], [1280, 3]]) {
      await checkLayout(width, columns)
    }
    assert.deepEqual(errors, [])
    console.log('PASS: compact Hive cards, 3/2/1 columns, long hostname and expanded settings')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
