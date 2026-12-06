import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/steering')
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
    const conversation = { id: 'steering', workspaceId: 'default', title: '调研测试', createdAt: '2026-12-02T01:00:00Z', updatedAt: '2026-12-02T01:00:00Z', turnCount: 0, turns: [] }
    const snapshot = () => structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [conversation], current: conversation })
    const listeners = new Set()
    let active
    const emit = (event) => {
      if (event.type === 'steering') {
        active.turn.steering ??= []
        const index = active.turn.steering.findIndex((message) => message.id === event.message.id)
        if (index < 0) active.turn.steering.push(event.message)
        else active.turn.steering[index] = event.message
        if (event.message.status === 'received') active.turn.parts.push({ type: 'steering', id: event.message.id })
      }
      for (const listener of listeners) listener(active.id, structuredClone(event))
    }
    const sheet = { sheetId: 'sheet', name: '日经营汇总', headerRow: 1, rowCount: 2, columnCount: 2 }
    const workbook = { fileId: 'book', fileName: '经营数据.xlsx', importedAt: '2026-12-05', revision: 'a'.repeat(64), sheets: [sheet] }
    window.steeringFixture = {
      submissions: [], references: [], sentOptions: [], fail: false,
      receive() {
        const last = active.turn.steering.at(-1)
        emit({ type: 'steering', message: { ...last, status: 'received' } })
        active.turn.parts.push({ type: 'text', text: '已按补充要求继续。' })
        active.turn.answer += '已按补充要求继续。'
        emit({ type: 'assistant_delta', text: '已按补充要求继续。' })
      },
      finish() { active.turn.finished = true; active.resolve(); active = undefined },
    }
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question, _context, options) {
        window.steeringFixture.sentOptions.push(options)
        const turn = { question, answer: '正在调研。', tools: [], finished: false, parts: [{ type: 'text', text: '正在调研。' }] }
        conversation.turns.push(turn); conversation.turnCount++
        const result = new Promise((resolve, reject) => { active = { id, turn, resolve, reject } })
        emit({ type: 'message_accepted', attachments: [] })
        emit({ type: 'assistant_delta', text: '正在调研。' })
        return result
      },
      async steer(runId, id, text, references) {
        if (window.steeringFixture.fail) throw new Error('模拟发送失败')
        assertActive(runId)
        window.steeringFixture.submissions.push(text)
        window.steeringFixture.references.push(references)
        emit({ type: 'steering', message: { id, text, references, status: 'queued' } })
      },
      async cancel() {
        for (const message of active.turn.steering ?? []) if (message.status === 'queued') emit({ type: 'steering', message: { ...message, status: 'failed', error: '已停止' } })
        active.turn.error = '已停止回复。'; active.reject(new Error('已停止回复。')); active = undefined
      },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: {
        async listWorkbooks() { return { ok: true, data: [workbook] } },
        async readSheetPage() { return { ok: true, data: { sheet, revision: workbook.revision, columns: [{ id: 'A', label: '日期', kind: 'text' }, { id: 'B', label: '营业额', kind: 'number' }], rows: [{ excelRow: 2, values: { A: '2026-12-01', B: 100 } }, { excelRow: 3, values: { A: '2026-12-02', B: 200 } }] } } },
      },
    }
    function assertActive(id) { if (active?.id !== id) throw new Error('任务已结束') }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const input = page.getByRole('textbox', { name: '经营问题' })
  await input.fill('帮我调研咖啡机')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('button', { name: '停止回复' }).waitFor()
  assert.equal(await input.isEnabled(), true)
  await input.fill('等等，只看预算两千元以内的')
  await input.press('Enter')
  const staged = page.getByLabel('待发送的引导消息')
  await staged.waitFor()
  assert.deepEqual(await page.evaluate(() => window.steeringFixture.submissions), [])
  await staged.getByRole('button', { name: '编辑', exact: true }).click()
  assert.equal(await input.inputValue(), '等等，只看预算两千元以内的')
  await input.press('Enter')
  await page.screenshot({ path: join(output, 'staged.png') })
  await staged.getByRole('button', { name: '引导', exact: true }).click()
  await page.getByText('等待接入：等等，只看预算两千元以内的', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.steeringFixture.submissions), ['等等，只看预算两千元以内的'])
  await page.evaluate(() => window.steeringFixture.receive())
  await page.getByLabel('已接入的引导消息').waitFor()
  await page.screenshot({ path: join(output, 'received.png') })
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  await page.getByRole('gridcell', { name: '100', exact: true }).click()
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  const pendingRefs = page.getByLabel('待发送的数据引用', { exact: true })
  await pendingRefs.waitFor()
  // A reference without extra text must still be steerable.
  await input.fill('')
  await page.getByRole('button', { name: '暂存引导', exact: true }).click()
  await page.evaluate(() => { window.steeringFixture.fail = true })
  await staged.getByRole('button', { name: '引导', exact: true }).click()
  await page.getByText('模拟发送失败', { exact: true }).waitFor()
  assert.equal(await pendingRefs.isVisible(), true)
  await page.evaluate(() => { window.steeringFixture.fail = false })
  await staged.getByRole('button', { name: '引导', exact: true }).click()
  await pendingRefs.waitFor({ state: 'detached' })
  const submittedRefs = await page.evaluate(() => window.steeringFixture.references.at(-1))
  assert.equal(submittedRefs[0].context.range, 'B2')
  assert.equal(submittedRefs[0].context.revision, 'a'.repeat(64))
  await page.evaluate(() => window.steeringFixture.receive())
  await page.getByLabel('已接入的引导消息').last().getByLabel('提问引用的数据', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'received-reference.png') })
  await page.getByRole('gridcell', { name: '200', exact: true }).click()
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  await pendingRefs.waitFor()
  await input.fill('再看一下售后')
  await input.press('Enter')
  await page.evaluate(() => { window.steeringFixture.fail = true })
  await staged.getByRole('button', { name: '引导', exact: true }).click()
  await page.getByText('模拟发送失败', { exact: true }).waitFor()
  assert.equal(await staged.isVisible(), true, 'failed submission preserves the draft')
  await page.evaluate(() => { window.steeringFixture.fail = false; window.steeringFixture.finish() })
  await staged.getByRole('button', { name: '发送', exact: true }).waitFor()
  await input.fill('这条文字还没有提交')
  await staged.getByRole('button', { name: '发送', exact: true }).click()
  await staged.waitFor({ state: 'detached' })
  await pendingRefs.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.steeringFixture.sentOptions.at(-1).references[0].context.range), 'B3', 'end-of-run fallback must keep the table reference')
  assert.equal(await input.inputValue(), '这条文字还没有提交', 'sending a staged correction must preserve a newer draft')
  await page.getByRole('button', { name: '停止回复' }).click()
  await page.setViewportSize({ width: 700, height: 800 })
  await page.screenshot({ path: join(output, 'narrow.png') })
  assert.deepEqual(errors, [])
  console.log('Steering UI passed: stage/edit/reference-only/send/receipt/reference-failure/end-of-run-reference/narrow layout')
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
