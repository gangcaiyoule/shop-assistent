import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'
import { createStoreService } from '../desktop-dist/store-service.mjs'

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'frontend/dist')
const profile = await mkdtemp(join(tmpdir(), 'seller-ui-')), output = join(root, 'output/store-sellers')
await mkdir(output, { recursive: true }); await mkdir(join(profile, 'managed-stores/xianyu'), { recursive: true })
const product = { itemId: '123', title: '原卖家的商品', price: 1, floorPrice: 1, facts: '测试商品', shipping: '无', dispatch: '立即', instructions: '简洁', deliveryText: '合成交付文字', enabled: true }
await writeFile(join(profile, 'managed-stores/xianyu/state.json'), JSON.stringify({ version: 1, account: '100', accountName: '原卖家', config: { products: [product], intervalSeconds: 15 }, conversations: [], records: [], handled: {}, deliveryOrderIds: ['999'] }))
let login = '200', writes = 0
const snapshot = () => ({ gate: 'ok', account: login, conversations: [{ key: 'shared', name: '买家 ' + login, unread: true, active: false }], threads: [{ key: 'shared', name: '买家 ' + login, account: login, peerId: '300', itemId: '123', signature: 's', messages: [{ key: 'm1', direction: 'buyer', text: '你好', time: '2026-12-04T05:00:00Z' }] }], messages: [], draft: '', signature: '' })
const adapter = { platform: 'xianyu', transport: 'websocket', connected: () => false, open: async () => {}, identify: async () => ({ account: login, name: login === '100' ? '原卖家' : '朋友的卖家号' }), inspect: async () => snapshot(), session: async () => { throw new Error('UI check must not start automation') } }
const service = createStoreService(profile, { adapter, decide: async () => { writes++; throw new Error('must not call AI') } })
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/fixture/command') {
      let body = ''; for await (const part of request) body += part
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await service.command(JSON.parse(body)))); return
    }
    if (request.url?.startsWith('/fixture/login/')) { login = request.url.split('/').at(-1); response.end('ok'); return }
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch (error) { response.writeHead(500).end(error.message) }
})
let browser
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    const workspace = { id: 'default', name: '测试目录', path: 'C:/fixtures', available: true, isDefault: true }
    window.shopDesktop = {
      history: async () => ({ workspaces: [workspace], conversations: [], draftWorkspaceId: 'default' }),
      onEvent: () => () => {}, data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
      xianyuStore: { command: async input => { const r = await fetch('/fixture/command', { method: 'POST', body: JSON.stringify(input) }); if (!r.ok) throw new Error(await r.text()); return r.json() } },
    }
  })
  const url = `http://127.0.0.1:${server.address().port}`
  await page.goto(url); await page.getByRole('button', { name: '闲鱼托管', exact: true }).click()
  const surface = page.getByRole('region', { name: '闲鱼托管', exact: true })
  await surface.getByRole('radio', { name: /商品与规则/ }).click()
  await surface.getByLabel('商品名称', { exact: true }).fill('未保存的新规则')
  await surface.getByRole('button', { name: '识别 / 切换卖家' }).click()
  await surface.getByText('浏览器登录卖家：朋友的卖家号（200）', { exact: true }).waitFor()
  assert.equal(await surface.getByRole('button', { name: '开启托管', exact: true }).isEnabled(), false)
  for (const width of [1440, 680, 440]) {
    await page.setViewportSize({ width, height: 1000 })
    assert.equal(await surface.evaluate(el => el.scrollWidth > el.clientWidth + 1), false, `overflow at ${width}`)
    await page.screenshot({ path: join(output, `switch-${width}.png`) })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await surface.getByLabel('复制当前表单中的商品规则到新卖家').check()
  await surface.getByRole('button', { name: '确认切换到此卖家', exact: true }).click()
  await surface.getByRole('heading', { name: '朋友的卖家号 · 200', exact: true }).waitFor()
  assert.equal(await surface.getByLabel('商品名称', { exact: true }).inputValue(), '未保存的新规则')
  assert.equal(await surface.getByLabel('为这件商品开启自动接待').isChecked(), false)
  assert.equal((await service.command({ method: 'status' })).state, 'stopped')
  // Switching back restores A's unsaved form, while A's saved rules remain unchanged.
  await page.request.get(url + '/fixture/login/100')
  await surface.getByRole('button', { name: '识别 / 切换卖家' }).click()
  await surface.getByText(/此卖家已有独立资料/).waitFor()
  assert.equal(await surface.getByLabel('复制当前表单中的商品规则到新卖家').count(), 0)
  await surface.getByRole('button', { name: '确认切换到此卖家', exact: true }).click()
  await surface.getByRole('heading', { name: '原卖家 · 100', exact: true }).waitFor()
  assert.equal(await surface.getByLabel('商品名称', { exact: true }).inputValue(), '未保存的新规则')
  assert.equal((await service.command({ method: 'status' })).config.products[0].title, '原卖家的商品')
  await surface.getByRole('radio', { name: /商品与规则/ }).filter({ hasText: '未保存' }).waitFor()
  assert.equal(writes, 0); assert.deepEqual(errors, [])
  console.log('PASS: actual service + production UI, account detection/confirmation, explicit copy disabled by default, per-seller data and unsaved form restoration, 1440/680/440 layouts; no live accounts or messages.')
} finally { await browser?.close(); await service.dispose(); await new Promise(resolve => server.close(resolve)); await rm(profile, { recursive: true, force: true }) }
