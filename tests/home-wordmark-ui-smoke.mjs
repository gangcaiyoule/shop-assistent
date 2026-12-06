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
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' })[extname(target)] ?? 'application/octet-stream')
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
  page.on('request', request => { if (request.url().includes('handwriting-atlas-')) requests.push(request.url()) })
  const hasInk = () => page.locator('.home-wordmark').evaluate(canvas => {
    if (!canvas.width || !canvas.height) return false
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) return true
    return false
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('heading', { name: '今天，店里怎么样？' }).waitFor()
  assert.equal(await hasInk(), false, 'home starts clear')
  const foreground = page.locator('.chat-hero-mark')
  const originalSource = await foreground.getAttribute('src')
  assert.ok(originalSource.includes('lantern-wordmark-hero-'), 'foreground uses original static logo')
  const originalBox = await foreground.boundingBox()
  await page.waitForTimeout(4500)
  assert.equal(await hasInk(), false, 'idle home never starts playback')
  assert.equal(requests.length, 0, 'idle home does not load the animation asset')
  const home = page.locator('.desktop-chat-layout')
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(4500)
  assert.equal(await hasInk(), true, 'blank click starts playback')
  assert.equal(await foreground.getAttribute('src'), originalSource)
  assert.deepEqual(await foreground.boundingBox(), originalBox, 'foreground never moves')
  assert.equal(await page.locator('video').count(), 0, 'background uses dots rather than a video overlay')
  await page.screenshot({ path: join(output, 'home-wordmark-wide.png') })
  await page.waitForTimeout(2700)
  assert.equal(await hasInk(), false, 'completed playback clears the canvas')
  await page.locator('.composer-group').click({ position: { x: 300, y: 80 } })
  await page.waitForTimeout(300)
  assert.equal(await hasInk(), false, 'blank composer space does not replay')
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(1300)
  assert.equal(await hasInk(), true, 'blank click replays')
  assert.equal(requests.length, 1, 'replays reuse the decoded atlas')
  const input = page.getByPlaceholder('问问店里的经营情况…')
  const canvasBeforeTyping = await page.locator('.home-wordmark').elementHandle()
  await input.focus()
  assert.equal(await hasInk(), true, 'focusing composer preserves current playback')
  await input.fill('查看经营情况')
  assert.equal(await hasInk(), true, 'typing preserves current playback')
  assert.equal(await canvasBeforeTyping.evaluate(canvas => canvas === document.querySelector('.home-wordmark')), true, 'typing does not remount the canvas')
  await page.waitForTimeout(700)
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(5400)
  assert.equal(await hasInk(), false, 'typing and repeated clicks do not interrupt or restart playback')
  await home.click({ position: { x: 60, y: 80 } })
  await page.waitForTimeout(1400)
  assert.equal(await hasInk(), true, 'blank click replays even with a nonempty draft')
  await input.focus()
  assert.equal(await hasInk(), true, 'refocusing a nonempty input does not interrupt playback')
  await page.waitForTimeout(5800)
  assert.equal(await hasInk(), false, 'playback finishes naturally with the input focused')
  await input.fill('')
  await input.blur()
  await page.waitForTimeout(4300)
  assert.equal(await hasInk(), false, 'clearing and blurring the input never starts playback')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await home.click({ position: { x: 60, y: 80 } })
  assert.equal(await hasInk(), false, 'reduced motion disables playback')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForFunction(() => document.querySelector('.home-wordmark')?.width > 0)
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
  assert.equal(await page.locator('.home-wordmark').count(), 0, 'leaving home disposes canvas')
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
  await fallback.route('**/*handwriting-atlas-*.webp', route => route.abort())
  const fallbackPage = await fallback.newPage()
  const fallbackErrors = []
  fallbackPage.on('pageerror', error => fallbackErrors.push(error.message))
  await fallbackPage.goto(`http://127.0.0.1:${server.address().port}`)
  await fallbackPage.getByRole('heading', { name: '今天，店里怎么样？' }).waitFor()
  await fallbackPage.locator('.desktop-chat-layout').click({ position: { x: 60, y: 80 } })
  await fallbackPage.waitForTimeout(300)
  await fallbackPage.getByPlaceholder('问问店里的经营情况…').fill('素材失败时仍可输入')
  assert.equal(await fallbackPage.getByRole('button', { name: '发送问题', exact: true }).isEnabled(), true)
  assert.deepEqual(fallbackErrors, [], 'asset failure leaves the homepage usable')
  await fallback.close()
  console.log('Home dotted handwriting UI smoke passed: click-only/no-autoplay/draft-replay/no-interruption/reduced-motion/resize/navigation; screenshots and video:', output)
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
