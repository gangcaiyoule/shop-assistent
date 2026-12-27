import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/tasks-builtin')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
    response.setHeader('Content-Type', types[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1500, height: 984 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const listeners = new Set()
    const clearOutput = '库存告警检查完成\n\n数据日期：2026-12-27\n规则：预计可用天数 < 2 天\n结果：未发现原料缺货。'
    const shortageOutput = '## 原料库存告警\n\n预计可用天数小于 2 天的原料共 **2 项**。\n\n- **鲜奶**　3 盒　预计可用 **0.75 天**\n- **燕麦奶**　2 盒　预计可用 **1.20 天**\n\n数据日期：2026-12-27\n检查规则：预计可用天数 < 2 天'
    const missingOutput = '库存告警检查完成，当前没有包含「库存日报」的工作簿。'
    const builtin = {
      id: 'alert-1', title: '原料缺货告警', prompt: '内置库存检查任务，不调用助手。', kind: 'builtin', builtinId: 'inventory-shortage',
      workspaceId: 'default', schedule: { kind: 'interval', minutes: 60 }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: true, webEnabled: false,
      revision: 1, createdAt: '2026-12-28T00:50:00+08:00', updatedAt: '2026-12-28T00:50:00+08:00', nextRunAt: '2026-12-28T03:47:00+08:00', lastRunAt: '2026-12-28T02:47:00+08:00', lastStatus: 'succeeded',
    }
    const personal = {
      id: 'task-2', title: '调研原料价格', prompt: '去调研一下我们咖啡店原料价格是否有变化，有什么应对策略', workspaceId: 'default',
      schedule: { kind: 'once', at: '2026-12-27T09:00:00+08:00' }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: true, webEnabled: true,
      revision: 3, createdAt: '2026-12-26T09:00:00+08:00', updatedAt: '2026-12-27T09:00:00+08:00', lastRunAt: '2026-12-27T09:00:00+08:00', lastStatus: 'succeeded',
    }
    const alertRun = (patch = {}) => ({
      id: 'run-clear', taskId: builtin.id, taskTitle: builtin.title, taskRevision: 1, trigger: 'schedule', status: 'succeeded',
      scheduledAt: '2026-12-28T02:47:00+08:00', startedAt: '2026-12-28T02:47:01+08:00', finishedAt: '2026-12-28T02:47:02+08:00',
      snapshot: structuredClone(builtin), output: clearOutput, tools: [], checkResult: { state: 'clear', checkedDate: '2026-12-27', count: 0, thresholdDays: 2 }, ...patch,
    })
    const taskRun = {
      id: 'run-task', taskId: personal.id, taskTitle: personal.title, taskRevision: 3, trigger: 'schedule', status: 'succeeded',
      scheduledAt: '2026-12-27T09:00:00+08:00', startedAt: '2026-12-27T09:00:01+08:00', finishedAt: '2026-12-27T09:02:00+08:00',
      snapshot: structuredClone(personal), output: '## 调研结论\n\n原料价格整体稳定。', tools: [],
    }
    let tasks = [builtin, personal]
    let runs = [alertRun(), taskRun]
    const sortRuns = () => { runs.sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)) }
    const emitRun = (run) => {
      runs = [structuredClone(run), ...runs.filter((item) => item.id !== run.id)]
      sortRuns()
      for (const listener of listeners) listener({ type: 'run', run: structuredClone(run) })
    }
    const changed = () => { for (const listener of listeners) listener({ type: 'changed' }) }
    window.taskFixture = {
      calls: [],
      replaceAlertRun(patch) {
        const previous = runs.find((run) => run.taskId === builtin.id)
        const next = { ...structuredClone(previous), ...structuredClone(patch), id: previous.id }
        if (patch.checkResult === null) delete next.checkResult
        if (patch.error === undefined) delete next.error
        runs = runs.filter((run) => run.id !== previous.id)
        emitRun(next)
      },
      shortageOutput, missingOutput,
    }
    window.shopDesktop = {
      history: async () => ({ workspaces: [{ id: 'default', name: 'workspace', path: 'C:/fixture', available: true }], conversations: [], draftWorkspaceId: 'default' }),
      onEvent: () => () => {},
      data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
      tasks: {
        async list() { return structuredClone(tasks) },
        async runs() { return structuredClone(runs) },
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        async setEnabled(id, enabled) {
          window.taskFixture.calls.push(['setEnabled', id, enabled])
          tasks = tasks.map((task) => task.id === id ? { ...task, enabled, nextRunAt: enabled ? '2026-12-28T03:47:00+08:00' : undefined, revision: task.revision + 1 } : task)
          changed()
          return structuredClone(tasks.find((task) => task.id === id))
        },
        async runNow(id) {
          window.taskFixture.calls.push(['runNow', id])
          const task = tasks.find((item) => item.id === id)
          const run = { ...alertRun(), id: 'run-manual', taskId: id, taskTitle: task.title, trigger: 'manual', status: 'running', scheduledAt: '2026-12-28T02:51:00+08:00', startedAt: '2026-12-28T02:51:00+08:00', finishedAt: undefined, output: '', checkResult: undefined, snapshot: structuredClone(task) }
          delete run.checkResult
          delete run.finishedAt
          emitRun(run)
          return structuredClone(run)
        },
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('heading', { name: '告警与定时任务', level: 1 }).waitFor()
  const alertRow = page.locator('.dianzhi-task-alert-row')
  const personalRow = page.locator('.dianzhi-task-personal-row')
  await alertRow.getByRole('heading', { name: '原料缺货告警', level: 3 }).waitFor()
  await alertRow.getByText('内置', { exact: true }).waitFor()
  await alertRow.getByText('当「库存日报」中原料预计可用不足 2 天时提醒你。', { exact: true }).waitFor()
  await alertRow.getByText('每 60 分钟检查一次', { exact: true }).waitFor()
  await alertRow.getByText(/未发现异常/).waitFor()
  assert.equal(await page.locator('.dianzhi-alert-card').count(), 0, 'built-in alerts should render as flat rows, not cards')
  assert.equal(await page.getByRole('group', { name: '筛选定时任务' }).count(), 0, 'the simplified list no longer renders a filter bar')
  const alertQuick = alertRow.getByRole('button', { name: '立即检查', exact: true })
  const personalQuick = personalRow.getByRole('button', { name: '立即运行', exact: true })
  assert.equal(await alertQuick.isVisible(), true)
  assert.equal(await alertQuick.isEnabled(), true)
  assert.equal(await personalQuick.isVisible(), true)
  assert.equal(await personalQuick.isEnabled(), true)
  assert.equal(await page.getByRole('button', { name: '编辑任务：调研原料价格', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '删除任务：调研原料价格', exact: true }).count(), 0)
  await page.screenshot({ path: join(output, 'overview-clear.png'), fullPage: true })
  console.log('PASS: flat rows keep the immediate check/run action visible and move secondary actions out of the row')

  await alertRow.getByRole('button', { name: '更多操作：原料缺货告警', exact: true }).click()
  await page.getByRole('menuitem', { name: '检查记录', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('menuitem', { name: '检查记录', exact: true }).waitFor({ state: 'detached' })
  await personalRow.getByRole('button', { name: '更多操作：调研原料价格', exact: true }).click()
  await page.getByRole('menuitem', { name: '记录', exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '编辑任务', exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '删除任务', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'overview-menu.png'), fullPage: true })
  await page.getByRole('menuitem', { name: '记录', exact: true }).click()
  await page.getByRole('heading', { name: '调研原料价格', level: 1 }).waitFor()
  await page.getByRole('button', { name: '返回任务', exact: true }).click()
  await alertRow.waitFor()
  console.log('PASS: the overflow menu carries history, edit, and delete without cluttering the row')

  await page.getByRole('switch', { name: '暂停自动检查：原料缺货告警', exact: true }).click()
  await alertRow.getByText('自动检查已暂停，不会检查库存或发送告警', { exact: true }).waitFor()
  await alertRow.getByText('已暂停', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.dianzhi-task-alert-row [data-slot="switch"]')?.getAttribute('data-state') === 'unchecked')
  assert.deepEqual(await page.evaluate(() => window.taskFixture.calls.at(-1)), ['setEnabled', 'alert-1', false])
  assert.equal(await alertRow.getByRole('button', { name: '立即检查', exact: true }).isEnabled(), true, 'manual checks remain available while automatic checks are paused')
  await page.waitForTimeout(180)
  await page.screenshot({ path: join(output, 'overview-paused.png'), fullPage: true })
  await page.getByRole('switch', { name: '恢复自动检查：原料缺货告警', exact: true }).click()
  await page.getByRole('switch', { name: '暂停自动检查：原料缺货告警', exact: true }).waitFor()
  console.log('PASS: pausing hides the automatic check without taking away the direct manual check')

  await alertRow.getByRole('button', { name: '立即检查', exact: true }).click()
  const checking = alertRow.getByRole('button', { name: '检查中…', exact: true })
  await checking.waitFor()
  assert.equal(await checking.isDisabled(), true)
  assert.ok((await page.evaluate(() => window.taskFixture.calls)).some((call) => call[0] === 'runNow' && call[1] === 'alert-1'))
  await page.screenshot({ path: join(output, 'overview-checking.png'), fullPage: true })
  await page.evaluate(() => window.taskFixture.replaceAlertRun({
    status: 'succeeded', finishedAt: '2026-12-28T02:51:02+08:00', output: window.taskFixture.shortageOutput,
    checkResult: { state: 'shortage', checkedDate: '2026-12-27', count: 2, thresholdDays: 2 },
  }))
  await alertRow.getByText('发现 2 项原料预计可用不足 2 天', { exact: true }).waitFor()
  assert.equal(await alertRow.getAttribute('data-state'), 'shortage')
  await alertRow.getByRole('button', { name: '立即检查', exact: true }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.dianzhi-task-alert-row .dianzhi-task-quick')?.disabled)
  assert.equal(await alertRow.getByRole('button', { name: '立即检查', exact: true }).isEnabled(), true)
  await page.waitForTimeout(180)
  await alertRow.getByRole('button', { name: '查看告警', exact: true }).waitFor()
  await alertRow.getByText(/数据日期 12\/27/).waitFor()
  await alertRow.getByText(/上次检查 12\/28 02:51/).waitFor()
  await page.screenshot({ path: join(output, 'overview-shortage.png'), fullPage: true })
  console.log('PASS: immediate check shows an in-place checking state, then the alert summary and view-alert link')

  await page.evaluate(() => window.taskFixture.replaceAlertRun({
    output: window.taskFixture.missingOutput,
    checkResult: { state: 'unavailable', count: 0, thresholdDays: 2, reason: 'missing_workbook' },
  }))
  await alertRow.getByText(/未找到包含「库存日报」的工作簿。请先导入包含库存日报的经营数据/).waitFor()
  assert.equal(await alertRow.getByRole('button', { name: '查看告警', exact: true }).count(), 0)
  await page.screenshot({ path: join(output, 'overview-unavailable.png'), fullPage: true })

  await page.evaluate(() => window.taskFixture.replaceAlertRun({
    status: 'failed', output: '', error: '库存日报缺少「预计可用天数」列。', checkResult: null,
  }))
  await alertRow.getByText(/检查失败：库存日报缺少「预计可用天数」列。/).waitFor()
  assert.equal(await alertRow.getAttribute('data-state'), 'failed')
  await page.screenshot({ path: join(output, 'overview-failed.png'), fullPage: true })
  console.log('PASS: unavailable data and failed checks use compact inline notes rather than nested alert boxes')

  await page.evaluate(() => window.taskFixture.replaceAlertRun({
    status: 'succeeded', error: undefined, output: window.taskFixture.shortageOutput,
    checkResult: { state: 'shortage', checkedDate: '2026-12-27', count: 2, thresholdDays: 2 },
  }))
  await alertRow.getByRole('button', { name: '查看告警', exact: true }).click()
  await page.getByRole('heading', { name: '原料缺货告警', level: 1 }).waitFor()
  await page.getByText('系统直接按规则检查库存，每次结果都会保存在这里。', { exact: true }).waitFor()
  const record = page.locator('.dianzhi-task-run').first()
  await record.getByText('检查完成', { exact: true }).waitFor()
  await record.getByText('内置告警', { exact: true }).waitFor()
  await record.getByText('检查规则', { exact: true }).waitFor()
  await record.getByRole('button', { name: '再次检查', exact: true }).waitFor()
  assert.ok(!(await record.textContent()).includes('内置库存检查任务，不调用助手。'), 'the internal placeholder must not masquerade as an instruction')
  await page.screenshot({ path: join(output, 'history-shortage.png'), fullPage: true })
  await record.getByRole('button', { name: '收起详情', exact: true }).click()
  await page.screenshot({ path: join(output, 'history-collapsed.png'), fullPage: true })
  assert.deepEqual(errors, [])

  await page.getByRole('button', { name: '返回任务', exact: true }).click()
  await page.setViewportSize({ width: 760, height: 960 })
  await alertRow.getByRole('button', { name: '查看告警', exact: true }).waitFor()
  const overflow = await page.evaluate(() => {
    const workspace = document.querySelector('.dianzhi-tasks-workspace')
    const content = document.querySelector('.dianzhi-tasks-content')
    const rows = [...document.querySelectorAll('.dianzhi-task-row')]
    return { workspace: workspace.scrollWidth - workspace.clientWidth, content: content.scrollWidth - content.clientWidth, rows: Math.max(...rows.map((row) => row.scrollWidth - row.clientWidth)) }
  })
  assert.ok(overflow.workspace <= 1 && overflow.content <= 1 && overflow.rows <= 1, `narrow alert layout overflows: ${JSON.stringify(overflow)}`)
  await page.screenshot({ path: join(output, 'overview-narrow.png'), fullPage: true })
  assert.deepEqual(errors, [])
  console.log('Tasks built-in UI passed. Screenshots:', output)
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
