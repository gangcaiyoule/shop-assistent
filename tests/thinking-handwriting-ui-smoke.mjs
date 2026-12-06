import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/thinking-handwriting')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, recordVideo: { dir: output, size: { width: 1440, height: 960 } } })
  await context.addInitScript(() => {
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const current = { id: 'thinking', workspaceId: 'default', title: '测试手写状态', createdAt: '2026-12-06T00:00:00Z', updatedAt: '2026-12-06T00:00:00Z', turnCount: 1,
      turns: [] }
    const listeners = new Set()
    window.shopDesktop = {
      async history() { return { workspaces: [workspace], conversations: [current], current, draftWorkspaceId: 'default' } },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      async send(id, question) {
        current.turns.push({ runId: id, question, answer: '', tools: [], finished: false })
        for (const listener of listeners) listener(id, { type: 'message_accepted', text: question, attachments: [] })
        return new Promise(resolve => { window.finishThinking = resolve })
      },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
    }
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('textbox', { name: '经营问题' }).fill('看看店里的情况')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  const status = page.getByRole('status').filter({ hasText: '正在处理' })
  await status.waitFor()
  const mark = status.locator('.lantern-mark')
  const ink = mark.locator('.lantern-mark-writing')
  assert.equal(await ink.evaluate(node => getComputedStyle(node).display), 'block')
  assert.match(await ink.evaluate(node => getComputedStyle(node).maskImage), /lantern-handwriting-running/)
  const box = await mark.boundingBox()
  await page.waitForTimeout(500)
  const early = await mark.screenshot()
  await page.waitForTimeout(1800)
  const middle = await mark.screenshot()
  assert.notDeepEqual(early, middle, 'the alpha mask renders different handwriting frames')
  const laterBox = await mark.boundingBox()
  assert.equal(laterBox.width, box.width, 'writing reserves a stable width')
  assert.equal(laterBox.height, box.height, 'writing reserves a stable height')
  await page.screenshot({ path: join(output, 'thinking-handwriting.png') })
  await page.waitForTimeout(3500)
  const repeat = await mark.screenshot()
  assert.notDeepEqual(middle, repeat, 'handwriting loops while thinking')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await ink.evaluate(node => getComputedStyle(node).display), 'none')
  assert.equal(await mark.locator('img').evaluate(node => getComputedStyle(node).visibility), 'visible')
  const still = await mark.screenshot()
  await page.waitForTimeout(600)
  assert.deepEqual(await mark.screenshot(), still, 'reduced motion stays static')
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' })
  assert.equal(await ink.evaluate(node => getComputedStyle(node).display), 'none', 'forced colors uses the static fallback')
  await page.evaluate(() => window.finishThinking())
  await status.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.lantern-mark').count(), 0, 'thinking indicator disappears when the reply finishes')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('Thinking handwriting UI passed: visible stroke animation, loop, stable layout, reduced motion, forced colors. Output:', output)
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
