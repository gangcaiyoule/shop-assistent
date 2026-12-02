import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/workflow-smoke')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname))
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const initial = [
      { call_id: 'xhs', tool: 'research', input: { action: 'search', sources: ['xiaohongshu'], query: '冬季热饮' }, ok: true, result: { status: 'success', sourceResults: [{ source: 'xiaohongshu', status: 'success', items: [{ refId: 'xhs-ref', title: '热饮反馈', url: 'https://www.xiaohongshu.com/explore/sample' }], warnings: ['示例资料，不能代表总体偏好。'] }] } },
      { call_id: 'suning', tool: 'research', input: { action: 'search', sources: ['suning'], query: '咖啡机' }, ok: true, result: { status: 'success', sourceResults: [{ source: 'suning', status: 'success', items: [{ refId: 'suning-ref', title: '示例咖啡机', url: 'https://product.suning.com/sample.html', price: { text: '¥899', conditions: '需核对优惠' } }], warnings: ['展示价不是采购成本。'] }] } },
      { call_id: 'jd-failed', tool: 'research', input: { action: 'search', sources: ['jd'], query: '咖啡机' }, ok: false, result: { status: 'failed', sourceResults: [{ source: 'jd', status: 'failed', items: [], error: { code: 'NEED_LOGIN', message: '京东需要登录。' } }] } },
    ]
    const turn = { question: '帮我比较咖啡机和冬季热饮方向', answer: '已取得部分资料，京东需要登录。', tools: initial, finished: true }
    const conversation = { id: 'workflow', workspaceId: 'default', title: '冬季上新调研', createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:00:00Z', turnCount: 1, turns: [turn] }
    const summary = () => { const { turns, ...s } = conversation; return s }
    const snapshot = () => structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [summary()], current: conversation })
    const listeners = new Set()
    let active
    window.workflowFixture = {
      opened: [],
      emit(event) {
        const { type, ...call } = event
        const index = active.turn.tools.findIndex(c => c.call_id === call.call_id)
        if (index < 0) active.turn.tools.push(call)
        else active.turn.tools[index] = { ...active.turn.tools[index], ...call }
        for (const listener of listeners) listener(active.id, structuredClone(event))
      },
      finish() { active.turn.finished = true; active.resolve(); active = undefined },
    }
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question) {
        const turn = { question, answer: '', tools: [], finished: false }
        conversation.turns.push(turn); conversation.turnCount++
        const p = new Promise((resolve, reject) => { active = { id, turn, resolve, reject } })
        for (const listener of listeners) listener(id, { type: 'message_accepted', attachments: [] })
        return p
      },
      async cancel() { active.turn.error = '已停止回复。'; active.turn.finished = true; active.reject(new Error('已停止回复。')); active = undefined },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: { async status() { return { channels: [], profiles: [], daemonRunning: false } }, async openReference(ref) { window.workflowFixture.opened.push(ref) } },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const entry = () => page.getByRole('button', { name: /查看调研流程/ }).last()
  const node = id => page.locator(`.react-flow__node[data-id="${id}"]`)
  await entry().click()
  await node('channel:suning').waitFor()
  await node('call:suning:suning').click()
  const detail = page.getByRole('complementary', { name: '节点详情' })
  const fitsCanvas = () => page.waitForFunction(() => {
    const canvas = document.querySelector('.workflow-canvas')?.getBoundingClientRect()
    return canvas && [...document.querySelectorAll('.react-flow__node')].every(n => {
      const r = n.getBoundingClientRect()
      return r.left >= canvas.left - 2 && r.right <= canvas.right + 2 && r.top >= canvas.top - 2 && r.bottom <= canvas.bottom + 2
    })
  })
  await detail.getByText('示例咖啡机', { exact: true }).waitFor()
  await detail.getByRole('button', { name: '打开来源' }).click()
  assert.deepEqual(await page.evaluate(() => window.workflowFixture.opened), ['suning-ref'])
  await detail.getByText('展示价不是采购成本。', { exact: true }).waitFor()
  await node('call:jd-failed:jd').click()
  await detail.getByText('京东需要登录。', { exact: true }).waitFor()
  await fitsCanvas()
  await page.screenshot({ path: join(output, 'workflow-desktop.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: '经营问题' }).fill('继续查苏宁咖啡机')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  const input = { action: 'search', sources: ['suning'], query: '咖啡机' }
  await page.evaluate(input => window.workflowFixture.emit({ type: 'tool_start', call_id: 'live-search', tool: 'research', input }), input)
  await entry().click()
  await node('call:live-search:suning').waitFor()
  assert.equal(await node('call:live-search:suning').locator('[data-state="running"]').count(), 2)
  const before = await node('call:live-search:suning').getAttribute('style')
  await page.evaluate(input => window.workflowFixture.emit({ type: 'tool_result', call_id: 'live-search', tool: 'research', input, ok: true,
    result: { status: 'success', sourceResults: [{ source: 'suning', status: 'success', items: [{ refId: 'live-ref', title: '新商品', url: 'https://product.suning.com/live.html' }] }] } }), input)
  await node('call:live-search:suning').getByText('已完成', { exact: true }).waitFor()
  assert.equal(await node('call:live-search:suning').getAttribute('style'), before)
  await page.evaluate(() => window.workflowFixture.emit({ type: 'tool_start', call_id: 'live-read', tool: 'research', input: { action: 'read', sources: ['suning'], target: 'live-ref' } }))
  await node('call:live-read:suning').waitFor()
  assert.equal(await page.locator('.react-flow__edge[data-testid="rf__edge-call:live-search:suning>call:live-read:suning"]').count(), 1)
  await node('call:live-read:suning').focus()
  await page.keyboard.press('Enter')
  await detail.getByText('等待工具返回资料。', { exact: true }).waitFor()
  await page.setViewportSize({ width: 600, height: 850 })
  await fitsCanvas()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: join(output, 'workflow-narrow.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '停止回复', exact: true }).click()
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  await entry().click()
  await node('call:live-read:suning').getByText('未完成', { exact: true }).waitFor()
  assert.equal(await node('call:live-read:suning').locator('[data-state="running"]').count(), 0)
  await page.keyboard.press('Escape')
  assert.deepEqual(errors, [])
  console.log('PASS: saved multi-channel graph, Suning source opening, failures, streaming updates, provenance edges, stable positions, keyboard selection, narrow layout and stop recovery')
  console.log('Screenshots:', output)
} finally {
  await browser?.close()
  await new Promise(done => server.close(done))
}
