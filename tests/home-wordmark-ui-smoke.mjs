import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/home-wordmark')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.mp4': 'video/mp4' })[extname(target)] ?? 'application/octet-stream')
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
    const snapshot = { workspaces: [workspace], conversations: [], current: null, draftWorkspaceId: 'default' }
    window.shopDesktop = {
      async history() { return structuredClone(snapshot) },
      onEvent() { return () => {} },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
    }
  })
  const page = await context.newPage()
  const errors = []
  const requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (request.url().includes('lantern-handwriting-') && request.url().endsWith('.mp4')) requests.push(request.url()) })
  const hasInk = () => page.locator('.home-wordmark').evaluate(mark => mark.dataset.playing === 'true')
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('heading', { name: '今天，店里怎么样？' }).waitFor()
  assert.equal(await hasInk(), false, 'home starts clear')
  await page.waitForTimeout(1800)
  assert.equal(await hasInk(), true, 'idle home plays automatically')
  assert.equal(await page.locator('.home-wordmark video').evaluate(video => !video.paused && video.currentTime > .4 && video.videoWidth === 600), true, 'decoded video advances')
  await page.screenshot({ path: join(output, 'home-wordmark-wide.png') })
  await page.waitForTimeout(5200)
  assert.equal(await hasInk(), false, 'completed playback returns to final still')
  assert.equal(await page.locator('.home-wordmark img').evaluate(img => img.complete && img.naturalWidth > 0), true)
  await page.screenshot({ path: join(output, 'home-wordmark-complete.png') })
  await page.locator('.composer-group').click({ position: { x: 300, y: 80 } })
  await page.waitForTimeout(300)
  assert.equal(await hasInk(), false, 'blank composer space does not replay')
  const home = page.locator('.desktop-chat-layout')
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(1300)
  assert.equal(await hasInk(), true, 'blank click replays')
  assert.ok(requests.length >= 1, 'video is loaded lazily')
  const input = page.getByPlaceholder('问问店里的经营情况…')
  await input.focus()
  assert.equal(await hasInk(), false, 'focusing composer stops playback')
  await input.fill('查看经营情况')
  assert.equal(await hasInk(), false, 'draft stops handwriting')
  await input.fill('')
  await page.getByRole('heading', { name: '今天，店里怎么样？' }).click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await home.click({ position: { x: 60, y: 80 } })
  assert.equal(await hasInk(), false, 'reduced motion disables playback')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(1400)
  assert.equal(await hasInk(), true, 'motion preference can be restored')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.equal(await hasInk(), false, 'hidden page clears animation')
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(1400)
  await page.setViewportSize({ width: 820, height: 720 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(output, 'home-wordmark-narrow.png') })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'narrow home has no horizontal overflow')
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  assert.equal(await page.locator('.home-wordmark').count(), 0, 'leaving home disposes video')
  assert.deepEqual(errors, [])
  await context.close()
  const fallback = await browser.newContext()
  await fallback.addInitScript(() => {
    window.shopDesktop = {
      async history() { return { workspaces: [{ id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }], conversations: [], current: null, draftWorkspaceId: 'default' } },
      onEvent() { return () => {} },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
    }
  })
  await fallback.route('**/*lantern-handwriting-*.mp4', route => route.abort())
  const fallbackPage = await fallback.newPage()
  const fallbackErrors = []
  fallbackPage.on('pageerror', error => fallbackErrors.push(error.message))
  await fallbackPage.goto(`http://127.0.0.1:${server.address().port}`)
  await fallbackPage.waitForTimeout(5000)
  await fallbackPage.getByPlaceholder('问问店里的经营情况…').fill('素材失败时仍可输入')
  assert.equal(await fallbackPage.getByRole('button', { name: '发送问题', exact: true }).isEnabled(), true)
  assert.deepEqual(fallbackErrors, [], 'asset failure leaves the homepage usable')
  await fallback.close()
  console.log('Home handwriting UI smoke passed: idle/replay/composer/reduced motion/resize/navigation; screenshots and video:', output)
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
