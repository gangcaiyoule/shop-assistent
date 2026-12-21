import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'output', 'conversation-management-ui')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, 'frontend/dist', '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(path.startsWith(resolve(root, 'frontend/dist')))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? 'C:/Users/zscdavid/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe'
const browser = await chromium.launch({ headless: true, executablePath: executable })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })

try {
  await page.addInitScript(() => {
    const ids = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222', c: '33333333-3333-4333-8333-333333333333', d: '44444444-4444-4444-8444-444444444444' }
    const time = '2026-12-21T08:00:00.000Z'
    const workspace = { id: 'default', name: 'workspace', path: 'C:/fixtures/workspace', available: true, isDefault: true }
    const makeConversation = (id, title, overrides = {}) => ({
      id, workspaceId: 'default', title, titleSource: 'auto', createdAt: time, updatedAt: time, turnCount: 2,
      turns: [{ question: `关于${title}`, answer: '可以从销售和复购一起看。', tools: [], finished: true }], ...overrides,
    })
    const full = new Map([
      [ids.a, makeConversation(ids.a, '杭州门店调研')],
      [ids.b, makeConversation(ids.b, '新品定价复盘')],
      [ids.c, makeConversation(ids.c, '外卖活动周报', { hasPausedTask: true })],
      [ids.d, makeConversation(ids.d, '正在执行的调研')],
    ])
    let order = [ids.a, ids.b, ids.c, ids.d]
    let currentId = ids.b
    const calls = []
    const fixture = { calls, failRename: false, opened: [], order: () => [...order] }
    window.__fixture = fixture
    const summary = (id) => {
      const { turns: _turns, ...rest } = full.get(id)
      return structuredClone(rest)
    }
    const snapshot = () => ({
      workspaces: [workspace],
      conversations: order.map(summary),
      current: currentId ? structuredClone(full.get(currentId)) : undefined,
      draftWorkspaceId: 'default',
      activeRuns: full.has(ids.d) ? [{ runId: 'run-d', revision: 1, conversation: summary(ids.d), turn: { runId: 'run-d', question: '继续调研', answer: '', tools: [], finished: false, task: { id: 'task-d', state: 'running' } } }] : [],
    })
    window.shopDesktop = {
      history: async () => snapshot(),
      reset: async () => { currentId = undefined; return snapshot() },
      pickWorkspace: async () => null,
      selectWorkspace: async () => snapshot(),
      openConversation: async (id) => { currentId = id; fixture.opened.push(id); return snapshot() },
      renameConversation: async (id, title) => {
        calls.push(['rename', id, title])
        if (fixture.failRename) throw new Error('本地索引暂时不可写。')
        const item = full.get(id)
        item.title = title
        item.titleSource = 'user'
        return snapshot()
      },
      deleteConversation: async (id) => {
        calls.push(['delete', id])
        const at = order.indexOf(id)
        order = order.filter((item) => item !== id)
        full.delete(id)
        if (currentId === id) {
          const fallback = order[at] ?? order[at - 1]
          currentId = fallback
        }
        return snapshot()
      },
      reorderConversations: async (workspaceId, conversationIds) => {
        calls.push(['reorder', workspaceId, [...conversationIds]])
        assert.equal(workspaceId, 'default')
        assert.deepEqual([...conversationIds].sort(), [...order].sort())
        order = [...conversationIds]
        return snapshot()
      },
      send: async () => {},
      cancel: async () => {},
      steer: async () => {},
      respondChannel: async () => {},
      onEvent: () => () => {},
      data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.locator('.conversation-navigation').waitFor()
  const row = (id) => page.locator(`button[data-conversation-id="${id}"]`)
  const ids = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222', c: '33333333-3333-4333-8333-333333333333', d: '44444444-4444-4444-8444-444444444444' }
  const order = () => page.locator('.conversation-navigation button[data-conversation-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-conversation-id')))
  const waitTitle = (id, title) => page.waitForFunction(({ id, title }) => document.querySelector(`button[data-conversation-id="${id}"] span`)?.textContent === title, { id, title })
  const rightClick = async (id) => { await row(id).click({ button: 'right' }); await page.locator('.conversation-menu').waitFor() }
  const menu = () => page.locator('.conversation-menu')
  const menuItem = (name) => menu().getByRole('menuitem', { name: new RegExp(name) })

  assert.equal(await page.locator('.conversation-navigation button[aria-label*="更多"]').count(), 0)
  assert.equal(await page.locator('.conversation-navigation button').evaluateAll((nodes) => nodes.some((node) => /更多|管理|⋯|…/.test(node.textContent ?? '') || /更多|管理/.test(node.getAttribute('aria-label') ?? ''))), false)
  assert.equal(await menu().count(), 0)

  await rightClick(ids.a)
  assert.deepEqual((await menu().getByRole('menuitem').allTextContents()).map((text) => text.replace(/\s+/g, ' ').trim()), [
    '重命名F2', '上移一位Alt + ↑', '下移一位Alt + ↓', '删除对话',
  ])
  assert.equal(await row(ids.b).getAttribute('aria-current'), 'page')
  assert.deepEqual(await page.evaluate(() => window.__fixture.opened), [])

  await menuItem('重命名').click()
  const input = page.locator('.conversation-rename-input')
  await input.waitFor()
  assert.equal(await input.inputValue(), '杭州门店调研')
  assert.deepEqual(await input.evaluate((node) => [document.activeElement === node, node.selectionStart, node.selectionEnd]), [true, 0, 6])
  await input.fill('杭州下沙门店调研')
  await input.press('Enter')
  await waitTitle(ids.a, '杭州下沙门店调研')
  assert.ok(await page.evaluate(() => window.__fixture.calls.some((call) => call[0] === 'rename' && call[2] === '杭州下沙门店调研')))
  assert.equal(await row(ids.b).getAttribute('aria-current'), 'page')
  assert.deepEqual(await order(), [ids.a, ids.b, ids.c, ids.d])

  await row(ids.c).focus()
  await page.keyboard.press('F2')
  await input.waitFor()
  await input.fill('   ')
  await input.press('Enter')
  assert.match(await page.locator('.conversation-rename-error').innerText(), /不能为空/)
  assert.equal(await input.count(), 1)
  await input.press('Escape')
  await waitTitle(ids.c, '外卖活动周报')
  assert.equal(await input.count(), 0)

  await row(ids.c).focus()
  await page.keyboard.press('F2')
  await input.fill('外卖活动复盘')
  await input.press('Enter')
  await waitTitle(ids.c, '外卖活动复盘')

  await page.evaluate(() => {
    window.__keyLog = []
    window.addEventListener('keydown', (event) => window.__keyLog.push([event.key, event.altKey, event.target?.getAttribute?.('data-conversation-id')]), true)
  })
  await row(ids.c).focus()
  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForTimeout(300)
  console.log('DEBUG', await page.evaluate(() => ({ keys: window.__keyLog, active: document.activeElement?.getAttribute?.('data-conversation-id'), calls: window.__fixture.calls.slice(-3), order: window.__fixture.order() })))
  await page.waitForFunction((expected) => window.__fixture.order().join() === expected, [ids.a, ids.c, ids.b, ids.d].join())
  await page.waitForFunction((expected) => Array.from(document.querySelectorAll('.conversation-navigation button[data-conversation-id]')).map((node) => node.getAttribute('data-conversation-id')).join() === expected, [ids.a, ids.c, ids.b, ids.d].join())
  assert.equal(await row(ids.b).getAttribute('aria-current'), 'page')
  await rightClick(ids.c)
  await menuItem('下移一位').click()
  await page.waitForFunction((expected) => window.__fixture.order().join() === expected, [ids.a, ids.b, ids.c, ids.d].join())

  const boxA = await row(ids.a).boundingBox()
  const boxD = await row(ids.d).boundingBox()
  assert.ok(boxA && boxD)
  await page.mouse.move(boxA.x + 55, boxA.y + boxA.height / 2)
  await page.mouse.down()
  await page.mouse.move(boxA.x + 70, boxA.y + boxA.height / 2 + 12, { steps: 3 })
  await page.locator('.conversation-drag-ghost').waitFor()
  await page.mouse.move(boxD.x + 60, boxD.y + boxD.height - 2, { steps: 10 })
  await page.locator('.conversation-drop-indicator').waitFor()
  await page.screenshot({ path: join(output, 'dragging.png') })
  await page.mouse.up()
  await page.waitForFunction((expected) => window.__fixture.order().join() === expected, [ids.b, ids.c, ids.d, ids.a].join())
  await page.waitForFunction(() => !document.querySelector('.conversation-drag-ghost'))
  assert.deepEqual(await order(), [ids.b, ids.c, ids.d, ids.a])
  assert.equal(await row(ids.b).getAttribute('aria-current'), 'page', 'dropping a non-current row must not open it')

  await rightClick(ids.d)
  assert.match(await page.locator('.conversation-menu-note').innerText(), /正在执行，停止后可删除/)
  assert.equal(await menuItem('删除对话').getAttribute('aria-disabled'), 'true')
  await page.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })

  await rightClick(ids.c)
  await menuItem('删除对话').click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /删除「外卖活动复盘」？/)
  assert.match(await dialog.innerText(), /其中一个未完成的任务也会结束/)
  assert.match(await dialog.innerText(), /工作文件夹、已导入的文件和生成的内容都会保留/)
  const cancel = dialog.getByRole('button', { name: '取消' })
  assert.equal(await cancel.evaluate((node) => node === document.activeElement), true, '取消 should receive initial focus')
  await cancel.click()
  await dialog.waitFor({ state: 'detached' })

  await row(ids.a).focus()
  await page.evaluate(() => { window.__fixture.failRename = true })
  await rightClick(ids.a)
  await menuItem('重命名').click()
  await input.fill('这次保存会失败')
  await input.press('Enter')
  assert.match(await page.locator('.conversation-rename-error').innerText(), /无法重命名|不可写|重命名对话/)
  assert.equal(await input.count(), 1)
  await input.press('Escape')
  await page.evaluate(() => { window.__fixture.failRename = false })
  await row(ids.a).waitFor()

  await rightClick(ids.b)
  await menuItem('删除对话').click()
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /删除「新品定价复盘」？/)
  assert.equal(await dialog.getByRole('button', { name: '取消' }).evaluate((node) => node === document.activeElement), true)
  await dialog.getByRole('button', { name: '删除对话' }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.waitForFunction((expected) => Array.from(document.querySelectorAll('.conversation-navigation button[data-conversation-id]')).map((node) => node.getAttribute('data-conversation-id')).join() === expected, [ids.c, ids.d, ids.a].join())
  assert.deepEqual(await order(), [ids.c, ids.d, ids.a])
  assert.equal(await row(ids.c).getAttribute('aria-current'), 'page', 'deleting the current row selects the next row in the same folder')
  await page.waitForFunction((id) => document.activeElement?.getAttribute('data-conversation-id') === id, ids.c)

  assert.equal(await page.getByRole('menuitem', { name: /更多|管理/ }).count(), 0)
  assert.deepEqual(errors, [])
  await page.screenshot({ path: join(output, 'final.png') })
  console.log('PASS: conversation context menu, inline rename, validation, reorder, drag, delete confirmation and fallbacks')
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
