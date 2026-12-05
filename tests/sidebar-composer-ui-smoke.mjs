import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/sidebar-composer')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const workspace = { id: 'default', name: '望江路门店经营数据及小红书渠道分析的超长工作文件夹名称', path: 'C:/fixtures/long-workspace', available: true }
    let snapshot = { workspaces: [workspace], conversations: [], draftWorkspaceId: workspace.id }
    const clone = (value) => structuredClone(value)
    const listeners = new Set()
    window.__picks = 0
    window.__sent = []
    let finish
    window.shopDesktop = {
      history: async () => clone(snapshot),
      reset: async () => { snapshot.current = undefined; return clone(snapshot) },
      onEvent: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
      selectWorkspace: async () => clone(snapshot),
      pickWorkspace: async () => null,
      send: async (id, question, context, options) => {
        window.__sent.push({ question, options })
        snapshot.current = { id: 'composer-test', workspaceId: workspace.id, title: question, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), turnCount: 1, turns: [] }
        snapshot.conversations = [{ ...snapshot.current }]
        listeners.forEach((listener) => listener(id, { type: 'conversation_started', conversation: clone(snapshot.current) }))
        snapshot.current.turns.push({ question, answer: '', tools: [], finished: false, options })
        listeners.forEach((listener) => listener(id, { type: 'message_accepted', attachments: [], options }))
        await new Promise((resolve) => { finish = resolve })
        snapshot.current.turns[0].finished = true
      },
      cancel: async () => finish?.(),
      steer: async () => {},
      attachments: { pick: async () => { window.__picks++; return [] } },
      research: { status: async () => ({ channels: [], profiles: [] }) },
      data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const input = page.getByRole('textbox', { name: '经营问题', exact: true })
  const tools = page.getByRole('button', { name: '对话工具', exact: true })
  const picker = page.getByRole('button', { name: '选择工作文件夹', exact: true })
  const send = page.getByRole('button', { name: '发送问题', exact: true })
  await picker.waitFor()
  const homeStyle = await page.locator('.composer-group').evaluate((node) => {
    const style = getComputedStyle(node)
    return [style.backgroundColor, style.borderRadius, style.borderWidth]
  })
  await input.fill('草稿在页面间保留')
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.equal(await input.inputValue(), '草稿在页面间保留')
  assert.equal(await page.locator('.workspace-picker-path').count(), 0)
  assert.deepEqual(await page.locator('.composer-group').evaluate((node) => {
    const style = getComputedStyle(node)
    return [style.backgroundColor, style.borderRadius, style.borderWidth]
  }), homeStyle)

  async function assertControlsFit() {
    const result = await page.locator('.composer-group').evaluate((group) => {
      const rect = group.getBoundingClientRect()
      return {
        overflow: group.scrollWidth > group.clientWidth + 1,
        outside: [...group.querySelectorAll('.composer-actions button')].filter((button) => {
          const box = button.getBoundingClientRect()
          return box.width <= 0 || box.left < rect.left - 1 || box.right > rect.right + 1 || box.bottom > rect.bottom + 1
        }).map((button) => button.getAttribute('aria-label') ?? button.textContent),
      }
    })
    assert.deepEqual(result, { overflow: false, outside: [] })
  }
  const resize = page.getByRole('separator', { name: '调整助手栏宽度', exact: true })
  const handle = await resize.boundingBox()
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(1430, handle.y + handle.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.waitForFunction(() => document.querySelector('#desktop-assistant').clientWidth <= 282)
  await assertControlsFit()
  assert.equal(await picker.locator('span').evaluate((node) => node.scrollWidth > node.clientWidth), true, 'long workspace name truncates')
  await page.screenshot({ path: join(output, 'sidebar-280.png'), animations: 'disabled' })
  await page.locator('.composer-group').screenshot({ path: join(output, 'sidebar-input-280.png'), animations: 'disabled' })

  await tools.press('Enter')
  await page.getByRole('menuitem', { name: '添加图片或 Excel 附件', exact: true }).press('Enter')
  await page.waitForFunction(() => window.__picks === 1)
  await tools.click()
  const web = page.getByRole('menuitemcheckbox', { name: '联网搜索', exact: true })
  assert.equal(await web.getAttribute('aria-checked'), 'true')
  await web.click()
  assert.equal(await web.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await tools.click()
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  await page.locator('.research-popover').waitFor()
  await page.keyboard.press('Escape')
  await picker.click()
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).waitFor()
  await page.keyboard.press('Escape')

  const width = await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth)
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.ok(Math.abs(await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth) - width) < 3)
  assert.equal(await input.inputValue(), '草稿在页面间保留')
  await assertControlsFit()
  await input.press('End')
  await input.press('Shift+Enter')
  assert.match(await input.inputValue(), /\n$/)
  await input.press('Enter')
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.__sent[0].options.webEnabled), false)
  await input.fill('补充要求')
  await assertControlsFit()
  await page.screenshot({ path: join(output, 'sidebar-streaming-280.png'), animations: 'disabled' })
  await input.fill('')
  await page.getByRole('button', { name: '停止回复', exact: true }).click()
  await send.waitFor()
  const wideHandle = await resize.boundingBox()
  await page.mouse.move(wideHandle.x + wideHandle.width / 2, wideHandle.y + wideHandle.height / 2)
  await page.mouse.down()
  await page.mouse.move(500, wideHandle.y + wideHandle.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.waitForFunction(() => document.querySelector('#desktop-assistant').clientWidth >= 598)
  await assertControlsFit()
  await page.screenshot({ path: join(output, 'sidebar-wide.png'), animations: 'disabled' })
  for (const width of [720, 440]) {
    await page.setViewportSize({ width, height: 900 })
    await assertControlsFit()
    assert.deepEqual(await page.locator('.composer-group').evaluate((node) => {
      const style = getComputedStyle(node)
      return [style.backgroundColor, style.borderRadius, style.borderWidth]
    }), homeStyle)
  }
  await assertControlsFit()
  await page.screenshot({ path: join(output, 'sidebar-sheet.png'), animations: 'disabled' })
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '诊断对话', exact: true }).click()
  await assertControlsFit()
  assert.deepEqual(errors, [])
  console.log('PASS: shared home/sidebar appearance; real drag to 280px; long workspace truncation; attachment, web and research menus; width/draft restoration; keyboard sending; streaming controls; narrow Sheet')
  console.log('Screenshots:', output)
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
