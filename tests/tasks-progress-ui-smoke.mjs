import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/tasks-progress')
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
    const listeners = new Set()
    const task = { id: 'task-1', title: '调研原料价格', prompt: '调研咖啡豆当前市场价格与应对策略', workspaceId: 'default', schedule: { kind: 'interval', minutes: 10 }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: false, webEnabled: true, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    let run = { id: 'run-1', taskId: task.id, taskTitle: task.title, taskRevision: 1, trigger: 'manual', status: 'running', scheduledAt: new Date().toISOString(), startedAt: new Date().toISOString(), snapshot: task, output: '', tools: [] }
    window.taskFixture = {
      reads: 0,
      update(value) { run = { ...run, ...value }; for (const listener of listeners) listener({ type: 'run', run: structuredClone(run) }) },
    }
    window.shopDesktop = {
      history: async () => ({ workspaces: [{ id: 'default', name: 'workspace', path: 'C:/fixture', available: true }], conversations: [], draftWorkspaceId: 'default' }),
      onEvent: () => () => {},
      data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
      tasks: {
        async list() { window.taskFixture.reads++; return [structuredClone(task)] },
        async runs() { window.taskFixture.reads++; return [structuredClone(run)] },
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        async cancel() { window.taskFixture.update({ status: 'cancelled', finishedAt: new Date().toISOString(), error: '本次执行已取消。', tools: run.tools.map((tool) => ({ ...tool, result: tool.result ?? '已取消', ok: tool.ok ?? false })) }) },
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '更多操作：调研原料价格', exact: true }).click()
  await page.getByRole('menuitem', { name: '记录', exact: true }).click()
  await page.getByText(/尚未收到进展/).waitFor()
  const initialReads = await page.evaluate(() => window.taskFixture.reads)
  await page.evaluate(() => window.taskFixture.update({
    output: '先搜索公开的咖啡豆行情，核对日期和包装规格。', lastActivityAt: new Date().toISOString(),
    tools: [{ call_id: 'search-1', tool: 'WebSearch', input: { query: '咖啡豆 批发价格 2026年12月' } }],
    parts: [{ type: 'text', text: '先搜索公开的咖啡豆行情，核对日期和包装规格。' }, { type: 'tool', call_id: 'search-1' }],
  }))
  await page.getByText('先搜索公开的咖啡豆行情，核对日期和包装规格。', { exact: true }).waitFor()
  await page.getByText('正在联网搜索：咖啡豆 批发价格 2026年12月', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.taskFixture.reads), initialReads, 'stream updates must not reload task definitions or history')
  await page.getByText('正在联网搜索：咖啡豆 批发价格 2026年12月', { exact: true }).click()
  await page.getByRole('region', { name: '工具执行记录' }).waitFor()
  await page.screenshot({ path: join(output, 'running.png') })
  await page.evaluate(() => window.taskFixture.update({
    output: '先搜索公开的咖啡豆行情，核对日期和包装规格。\n已取得公开报价，接下来核实是否为同一规格。', lastActivityAt: new Date().toISOString(),
    tools: [{ call_id: 'search-1', tool: 'WebSearch', input: { query: '咖啡豆 批发价格 2026年12月' }, result: '公开报价样本', ok: true }],
    parts: [{ type: 'text', text: '先搜索公开的咖啡豆行情，核对日期和包装规格。' }, { type: 'tool', call_id: 'search-1' }, { type: 'text', text: '已取得公开报价，接下来核实是否为同一规格。' }],
  }))
  await page.getByText('已取得公开报价，接下来核实是否为同一规格。', { exact: true }).waitFor()
  const text = await page.getByLabel('任务执行过程', { exact: true }).textContent()
  assert.ok(text.indexOf('先搜索公开') < text.indexOf('已取得公开报价'))
  await page.setViewportSize({ width: 700, height: 800 })
  await page.screenshot({ path: join(output, 'running-narrow.png') })
  await page.getByRole('button', { name: '取消本次执行', exact: true }).click()
  await page.getByText('本次执行已取消。', { exact: true }).waitFor()
  await page.getByText('查看执行过程', { exact: true }).click()
  await page.getByText('先搜索公开的咖啡豆行情，核对日期和包装规格。', { exact: true }).waitFor()
  assert.equal(await page.getByText(/已运行/).count(), 0)
  assert.deepEqual(errors, [])
  console.log('Tasks progress UI passed: live text/tools, no repeated history reads, ordering, cancellation, retained evidence and narrow layout')
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
