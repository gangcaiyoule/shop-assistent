import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/picture-teach-smoke')
await mkdir(output, { recursive: true })
const html = `<html><head><title>上新验证流程</title><style>.steps{display:flex;flex-wrap:wrap;gap:12px}.step{flex:1 1 180px;background:#f0f5ff;padding:18px;border-radius:10px}h2{font-size:20px}h3{font-size:16px;margin-top:0}</style></head><body><h2>先验证需求，再决定上新</h2><p>示意流程，具体结论需要真实调研验证。</p><div class="steps"><div class="step"><h3>① 收集反馈</h3><p>读取渠道内容，记录样本范围。</p></div><div class="step"><h3>② 比较机会</h3><p>对照认可点与顾虑，形成待验证假设。</p></div><div class="step"><h3>③ 小范围测试</h3><p>设定指标，再评估是否扩大投入。</p></div></div><script>parent.__pictureAttacked=true;fetch('https://blocked.invalid/script')</script><img src="https://blocked.invalid/image" onerror="parent.__pictureAttacked=true"><iframe src="https://blocked.invalid/frame"></iframe><meta http-equiv="refresh" content="0;url=https://blocked.invalid/nav"><a href="https://blocked.invalid/link">来源应放正文</a><style>@import url('https://blocked.invalid/style');</style></body></html>`
const answer = `先验证需求，再决定上新。\n\n\`\`\`html-preview\n${html}\n\`\`\`\n\n样本边界与[来源](https://example.com)保留在正文。\n\n\`\`\`html\n<div>普通代码示例</div>\n\`\`\``
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname))
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  const errors = [], requests = [], blocked = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (request.url().includes('blocked.invalid')) requests.push(request.url()) })
  page.on('requestfailed', request => { if (request.url().includes('blocked.invalid') && /csp/i.test(request.failure()?.errorText ?? '')) blocked.push(request.url()) })
  await page.addInitScript(({ answer }) => {
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const turn = { question: '请用图解说明如何验证上新机会', answer, tools: [], finished: true }
    const conversation = { id: 'picture', workspaceId: 'default', title: '图文讲解测试', createdAt: '2026-12-02T01:00:00Z', updatedAt: '2026-12-02T01:00:00Z', turnCount: 1, turns: [turn] }
    const listeners = new Set()
    let runId
    window.pictureFixture = { emit(event) { for (const listener of listeners) listener(runId, event) } }
    window.shopDesktop = {
      async history() { const { turns, ...summary } = conversation; return structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [summary], current: conversation }) },
      async send(id, question) { runId = id; conversation.turns.push({ question, answer: '', tools: [], finished: false }); for (const listener of listeners) listener(id, { type: 'message_accepted', attachments: [] }); return new Promise(() => {}) },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: { async status() { return { channels: [], profiles: [], daemonRunning: false } } },
    }
  }, { answer })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const picture = page.locator('.picture-teach').first()
  const frame = picture.frameLocator('iframe')
  await frame.getByRole('heading', { name: '先验证需求，再决定上新' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.picture-frame-hint'))
  assert.equal(await frame.locator('script').count(), 0, 'no script survives')
  assert.equal(await frame.locator('iframe, img, [href], [onerror]').count(), 0)
  assert.equal(await page.evaluate(() => window.__pictureAttacked), undefined)
  assert.deepEqual(requests, blocked, 'all external resource attempts must be blocked by CSP')
  assert.equal(await page.locator('.picture-teach').count(), 1, 'ordinary HTML stays code')
  await picture.getByRole('button', { name: '查看代码' }).click()
  assert.ok((await picture.locator('pre').textContent()).includes('<html>'))
  await picture.getByRole('button', { name: '复制图解源码' }).click()
  await picture.getByRole('button', { name: '源码已复制', exact: true }).waitFor()
  assert.equal(await picture.locator('[data-copy-state="copied"] svg').count(), 1)
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), html + '\n')
  await picture.getByRole('button', { name: '复制图解源码' }).waitFor()
  await picture.getByRole('button', { name: '预览', exact: true }).click()
  await picture.getByRole('button', { name: '放大图解' }).click()
  await page.getByRole('dialog').frameLocator('iframe').getByRole('heading', { name: '先验证需求，再决定上新' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '放大图解')
  await page.screenshot({ path: join(output, 'desktop.png') })
  await page.setViewportSize({ width: 600, height: 900 })
  await page.waitForFunction(() => { const f = document.querySelector('.picture-frame'); return f && f.getBoundingClientRect().width < 600 })
  assert.ok(await frame.locator('body').evaluate(el => el.scrollWidth <= window.innerWidth + 1))
  await page.screenshot({ path: join(output, 'narrow.png') })
  await page.reload()
  await page.locator('.picture-teach').frameLocator('iframe').getByText('① 收集反馈').waitFor()
  await page.getByRole('textbox', { name: '经营问题' }).fill('再画一张')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.evaluate(() => window.pictureFixture.emit({ type: 'assistant_delta', text: '```html-preview\n<div>生成中' }))
  await page.getByText('正在排版，完成后显示图解…').waitFor()
  assert.equal(await page.locator('.picture-teach').last().locator('iframe').count(), 0)
  await page.evaluate(() => window.pictureFixture.emit({ type: 'assistant_delta', text: '</div>\n```' }))
  await page.locator('.picture-teach').last().frameLocator('iframe').getByText('生成中').waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS: history, HTML isolation, resource blocking, preview/source, copy, expand/Escape/focus, narrow layout, streaming')
} finally { await browser?.close(); await new Promise(done => server.close(done)) }
