import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const cards = ['bilibili', 'jd'].map((source) => ({ id: crypto.randomUUID(), source, state: 'needs_login', message: '需要本人登录。', request: { action: 'search', sources: [source], query: '咖啡机' } }))
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const conversation = { id: crypto.randomUUID(), workspaceId: 'default', title: '咖啡机调研', createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', turnCount: 1,
      turns: [{ question: '帮我调研咖啡机', answer: '我会先继续查询其他已允许的资料。', tools: [], finished: true, channelRecoveries: cards }] }
    const snapshot = () => structuredClone({ workspaces: [workspace], conversations: [conversation], current: conversation, draftWorkspaceId: 'default' })
    window.shopDesktop = {
      async history() { return snapshot() },
      onEvent() { return () => {} },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: {},
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByLabel('B站登录卡片').waitFor()
  await page.waitForTimeout(400)
  for (const width of [1440, 700]) {
    await page.setViewportSize({ width, height: 960 })
    const samples = await page.evaluate(async () => {
      const viewport = document.querySelector('[data-slot="message-scroller-viewport"]')
      const timeline = document.querySelector('.message-timeline')
      const result = []
      for (let i = 0; i < 8; i++) {
        viewport.toggleAttribute('data-autoscrolling', i % 2 === 1)
        await new Promise(requestAnimationFrame)
        const rect = timeline.getBoundingClientRect()
        result.push({ auto: viewport.hasAttribute('data-autoscrolling'), width: viewport.clientWidth, x: rect.x, messageWidth: rect.width, scrollbar: getComputedStyle(viewport).scrollbarWidth })
      }
      viewport.removeAttribute('data-autoscrolling')
      return result
    })
    console.log(JSON.stringify({ width, samples }))
    assert.equal(new Set(samples.map((sample) => sample.auto)).size, 2, 'exercise both automatic scrolling states')
    assert.equal(new Set(samples.map((sample) => sample.width)).size, 1, 'automatic scrolling must keep the viewport width stable')
    assert.equal(new Set(samples.map((sample) => sample.x)).size, 1, 'automatic scrolling must not move messages sideways')
    assert.equal(new Set(samples.map((sample) => sample.messageWidth)).size, 1, 'automatic scrolling must not rewrap messages')
  }
  assert.deepEqual(errors, [])
  console.log('PASS: scrollbar gutter and message positions remain stable across automatic scrolling states')
} finally { await browser?.close(); await new Promise((resolve) => server.close(resolve)) }
