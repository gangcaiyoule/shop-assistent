import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve, join, relative, extname } from 'node:path'
import { chromium } from 'playwright-core'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'frontend/dist'), output = join(root, 'output/xianyu-store')
await mkdir(output, { recursive: true })
const server = createServer(async (req, res) => {
  try { const path = resolve(dist, '.' + new URL(req.url, 'http://localhost').pathname); assert.ok(!relative(dist, path).startsWith('..')); const file = extname(path) ? path : join(path, 'index.html'); res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(file)] ?? 'application/octet-stream'); res.end(await readFile(file)) }
  catch { res.writeHead(404).end() }
})
let browser
try {
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1695, height: 984 } })
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    const at = new Date().toISOString()
    const workspace = { id: 'default', name: '测试目录', path: 'C:/synthetic', available: true, isDefault: true }
    const state = { state: 'running', message: '合成测试', connected: true, account: '测试账号', config: { intervalSeconds: 15, products: [{ itemId: '123', title: '地址信息', enabled: true, price: 1, floorPrice: 1, facts: '地址信息', shipping: '无', dispatch: '核实付款后', instructions: '', deliveryText: '' }] }, conversations: [{ key: 'test-customer', name: '测试顾客', itemId: '123', mode: 'human', reason: '店主已接手。', unread: false, updatedAt: at, messages: [{ key: 'b1', direction: 'buyer', text: '你好，多少钱？' }] }], records: [], diagnostic: { at, skipped: 1, rejected: 0, messageCount: 1, checks: ['登录账号', '会话列表', '顾客会话', '当前会话', '聊天消息', '关联商品', '回复输入区'].map(label => ({ label, ok: true, detail: '已核实' })) } }
    window.sentFixture = []
    window.shopDesktop = {
      async history() { return { workspaces: [workspace], conversations: [], draftWorkspaceId: 'default' } },
      onEvent() { return () => {} }, data: { async listWorkbooks() { return { ok: true, data: [] } } },
      xianyuStore: { async command(input) {
        if (input.method === 'send') {
          window.sentFixture.push(input)
          state.records.unshift({ id: crypto.randomUUID(), at, action: 'reply', status: 'confirmed', conversationKey: input.key, customer: '测试顾客', text: input.text, basis: '店主手动回复' })
          state.conversations[0].messages.push({ key: crypto.randomUUID(), direction: 'seller', text: input.text, delivery: 'confirmed' })
        }
        return structuredClone(state)
      } },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: '闲鱼托管', exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name: '展开消息页检查结果', exact: true }).click()
  await page.getByRole('textbox', { name: '回复 测试顾客', exact: true }).fill('layout reproduction')
  const oldLayout = await page.addStyleTag({ content: '.xianyu-workspace{overflow:visible}.xianyu-inbox{min-height:0}.xianyu-chat{overflow:visible}.xianyu-chat>[data-slot=message-scroller]{min-height:180px}' })
  assert.equal(await page.locator('.xianyu-reply-footer button').evaluate(button => button.getBoundingClientRect().bottom > document.querySelector('.xianyu-footer').getBoundingClientRect().top), true, 'old layout must reproduce composer overflowing into footer')
  await oldLayout.evaluate(el => el.remove())
  for (const [width, height] of [[1695, 984], [1440, 900], [1280, 720], [1024, 768], [680, 820], [440, 900]]) {
    await page.setViewportSize({ width, height })
    const toggle = page.getByRole('button', { name: '展开消息页检查结果', exact: true })
    if (await toggle.count()) await toggle.click()
    const text = `synthetic reply ${width}`
    await page.getByRole('textbox', { name: '回复 测试顾客', exact: true }).fill(text)
    const send = page.getByRole('button', { name: '发送回复', exact: true })
    // Real pointer click: no force, no DOM invocation, no bypass of overlay checks.
    await send.click({ timeout: 5000 })
    await page.waitForFunction(text => window.sentFixture.some(x => x.text === text), text)
    assert.equal(await page.getByRole('textbox', { name: '回复 测试顾客', exact: true }).inputValue(), '')
    await page.screenshot({ path: join(output, `manual-send-${width}.png`) })
  }
  assert.equal(await page.evaluate(() => window.sentFixture.length), 6)
  assert.deepEqual(errors, [])
  console.log('PASS: reproduced old footer overlap; six actual pointer clicks reach manual-send handler after fix, with expanded diagnostics at desktop/narrow/short viewports. Synthetic API only; no platform messages.')
} finally { await browser?.close(); await new Promise(r => server.close(r)) }
