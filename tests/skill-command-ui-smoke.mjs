import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/skill-command')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(target)] ?? 'application/octet-stream')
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
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const conversation = { id: 'skill-command', workspaceId: 'default', title: '饮品创新调研', createdAt: '2026-12-26T11:00:00Z', updatedAt: '2026-12-26T11:00:00Z', turnCount: 0, turns: [] }
    const snapshot = () => structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [conversation], current: conversation })
    const listeners = new Set()
    let active
    const emit = (event) => {
      for (const listener of listeners) listener(active.id, structuredClone(event))
    }
    window.skillCommandFixture = { sent: [] }
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question, _context, options) {
        window.skillCommandFixture.sent.push(question)
        const turn = { question, answer: '', tools: [], finished: false, parts: [] }
        conversation.turns.push(turn)
        conversation.turnCount += 1
        const result = new Promise((resolve, reject) => { active = { id, turn, resolve, reject } })
        emit({ type: 'message_accepted', attachments: [], text: question, options: options ?? {} })
        emit({ type: 'tool_start', call_id: 'skill-call', tool: 'Skill', input: { skill: 'lantern-drink:drink-innovation-radar' } })
        emit({ type: 'tool_result', call_id: 'skill-call', tool: 'Skill', input: { skill: 'lantern-drink:drink-innovation-radar' }, result: 'Skill loaded', ok: true })
        emit({ type: 'assistant_delta', text: '已加载饮品创新雷达。' })
        return result
      },
      async cancel() {},
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: {
        async listWorkbooks() { return { ok: true, data: [] } },
        async readSheetPage() { return { ok: true, data: { sheet: null } } },
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const input = page.getByRole('textbox', { name: '经营问题' })
  const listbox = page.getByRole('listbox', { name: '选择 Skill' })

  await input.fill('/')
  await listbox.waitFor()
  const option = page.getByRole('option', { name: /饮品创新雷达/ })
  assert.equal(await option.count(), 1)
  assert.match(await option.innerText(), /\/drink-innovation-radar/)
  await page.screenshot({ path: join(output, 'menu.png') })

  await input.fill('/饮品')
  await option.waitFor()
  await option.click()
  assert.equal(await input.inputValue(), '/drink-innovation-radar ')
  await listbox.waitFor({ state: 'detached' })
  assert.equal(await input.evaluate((element) => element === document.activeElement), true, 'mouse selection keeps focus in the composer')

  await input.fill('/')
  await listbox.waitFor()
  await input.press('Escape')
  await listbox.waitFor({ state: 'detached' })
  await input.type('d')
  await listbox.waitFor()
  await input.press('ArrowDown')
  await input.press('Enter')
  assert.equal(await input.inputValue(), '/drink-innovation-radar ')
  await listbox.waitFor({ state: 'detached' })
  assert.equal(await input.evaluate((element) => element === document.activeElement), true, 'keyboard selection keeps focus in the composer')
  await page.screenshot({ path: join(output, 'selected.png') })

  await input.fill('/drink-innovation-radar 帮我看看秋冬能上什么新品')
  await input.press('Enter')
  await page.waitForFunction(() => window.skillCommandFixture.sent.length === 1)
  assert.deepEqual(await page.evaluate(() => window.skillCommandFixture.sent), ['/drink-innovation-radar 帮我看看秋冬能上什么新品'])
  await page.getByText('已加载领域 Skill 1 次', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'trace.png') })
  assert.deepEqual(errors, [])
  console.log('Skill command UI passed: open/filter/click/Escape/reopen/keyboard-select/send/Trace label')
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
