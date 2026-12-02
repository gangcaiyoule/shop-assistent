import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join, relative, extname } from 'node:path'
import { chromium } from 'playwright-core'

// Production renderer with explicitly synthetic IPC data; no real Bilibili login.
const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/bilibili-smoke')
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const turn = { question: '看看咖啡机视频的字幕', answer: '读取到字幕样本，未分析视频画面。', finished: true, tools: [{
      call_id: 'bili-subtitle', tool: 'research', input: { action: 'subtitle', sources: ['bilibili'], kind: 'video', target: 'BV1GJ411x7h7' }, ok: true,
      result: { action: 'subtitle', status: 'success', sourceResults: [{ source: 'bilibili', status: 'success', returnedCount: 1, scope: 'video_subtitle', warnings: ['测试字幕样本，未分析画面。'], items: [{ refId: 'bili-ref', source: 'bilibili', kind: 'subtitle', text: '测试字幕：先比较设备维护成本', url: 'https://www.bilibili.com/video/BV1GJ411x7h7', part: 1, fromSeconds: 10, toSeconds: 15, subtitleLanguage: 'ai-zh', subtitleType: 'ai' }] }] },
    }] }
    const conversation = { id: 'bili-ui', workspaceId: 'default', title: 'B站字幕测试', createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:00:00Z', turnCount: 1, turns: [turn] }
    window.biliFixture = { calls: [] }
    const state = { channels: [{ source: 'bilibili', label: 'B站', implemented: true, actions: ['search', 'read', 'comments', 'subtitle'], state: 'unknown', backend: 'opencli', kinds: ['video'], profileId: 'fixture-browser', message: 'B站测试连接，登录待确认。' }], profiles: [{ id: 'fixture-browser', label: '测试浏览器', connected: true }], daemonRunning: true }
    const action = async (method, ...args) => { window.biliFixture.calls.push({ method, args }); return structuredClone(state) }
    window.shopDesktop = {
      async history() { const { turns, ...summary } = conversation; return structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [summary], current: conversation }) },
      onEvent() { return () => {} }, data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: {
        status: () => action('status'), prepare: source => action('prepare', source), login: source => action('login', source),
        bind: (profile, source) => action('bind', profile, source), disconnect: source => action('disconnect', source),
        openReference: ref => action('openReference', ref), openBrowser: (kind, source) => action('openBrowser', kind, source),
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: '对话工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  await page.getByRole('combobox', { name: '选择调研渠道' }).click()
  await page.getByRole('option', { name: 'B站', exact: true }).click()
  await page.getByRole('button', { name: '首次连接指南' }).click()
  await page.getByText(/可以搜索B站视频、读取简介、评论样本和可用字幕/).waitFor()
  await page.getByRole('button', { name: '登录或处理验证' }).click()
  assert.ok(await page.evaluate(() => window.biliFixture.calls.some(c => c.method === 'login' && c.args[0] === 'bilibili')))
  await page.getByRole('button', { name: '重新检测' }).click()
  assert.ok(await page.evaluate(() => window.biliFixture.calls.some(c => c.method === 'prepare' && c.args[0] === 'bilibili')))
  await page.screenshot({ path: join(output, 'bilibili-connection.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /查看调研流程/ }).click()
  await page.locator('.react-flow__node[data-id="channel:bilibili"]').getByText('B站', { exact: true }).waitFor()
  await page.locator('.react-flow__node[data-id="call:bili-subtitle:bilibili"]').click()
  const detail = page.getByRole('complementary', { name: '节点详情' })
  await detail.getByText('测试字幕：先比较设备维护成本', { exact: true }).waitFor()
  await detail.getByRole('button', { name: '打开来源' }).click()
  assert.ok(await page.evaluate(() => window.biliFixture.calls.some(c => c.method === 'openReference' && c.args[0] === 'bili-ref')))
  await page.screenshot({ path: join(output, 'bilibili-subtitle.png') })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 600, height: 850 })
  await page.getByRole('button', { name: '对话工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  await page.getByRole('combobox', { name: '选择调研渠道' }).click()
  await page.getByRole('option', { name: 'B站', exact: true }).click()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: join(output, 'bilibili-narrow.png') })
  assert.deepEqual(errors, [])
  console.log('PASS: Bilibili picker, guide, login/detect IPC, subtitle workflow, source opening and narrow layout; data is synthetic.')
} finally {
  await browser?.close()
  await new Promise(done => server.close(done))
}
