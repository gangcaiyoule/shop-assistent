import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'output', 'artifact-integration')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, 'frontend/dist', '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(path.startsWith(resolve(root, 'frontend/dist')))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? 'C:/Users/zscdavid/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
await page.addInitScript(() => {
  const clone = (value) => structuredClone(value)
  const makeChart = (chartId, title) => ({ chartId, spec: { resultId: `result-${chartId}`, type: 'line', title, xKey: 'date', yKey: 'revenue' }, result: { resultId: `result-${chartId}`, columns: [{ key: 'date', label: '日期', kind: 'date' }, { key: 'revenue', label: '销售额', kind: 'number', unit: '元' }], rows: [{ date: '2026-11-27', revenue: 900 }, { date: '2026-11-28', revenue: 1200 }], sources: [], scope: '门店汇总' } })
  const a = makeChart('a', '会话销售趋势 A'), b = makeChart('b', '历史登记趋势 B'), taskChart = makeChart('task', '湖滨任务趋势 C')
  const now = '2026-11-29T00:00:00Z'
  const workspace = { id: 'default', name: '默认工作区', path: 'C:\\fixtures', isDefault: true, available: true }
  const branch = { ...workspace, id: 'branch', name: '湖滨店', path: 'C:\\fixtures\\branch', isDefault: false }
  const scope = { workspaceId: 'default', conversationId: 'conversation-1', runId: 'run-1' }
  const file = { id: 'report', kind: 'file', title: '经营分析报告', name: '经营分析报告.txt', mimeType: 'text/plain', sizeBytes: 60, createdAt: now, scope }
  const image = { ...file, id: 'picture', kind: 'image', title: '销售摘要图片', name: 'summary.png', mimeType: 'image/png', width: 320, height: 180 }
  const chartArtifact = (id, chart, customScope = scope) => ({ ...file, id, kind: 'chart', title: chart.spec.title, name: `${chart.chartId}.json`, mimeType: 'application/json', chartId: chart.chartId, scope: customScope })
  const artifactA = chartArtifact('artifact-a', a), artifactB = chartArtifact('artifact-b', b)
  const taskArtifact = chartArtifact('task-artifact', taskChart, { workspaceId: 'branch', taskId: 'task-1', runId: 'task-run-1' })
  const taskFile = { ...file, id: 'task-report', title: '湖滨任务报告', scope: taskArtifact.scope }
  const task = { id: 'task-1', title: '湖滨店巡检', prompt: '检查湖滨店经营数据。', workspaceId: 'branch', schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: true, webEnabled: true, revision: 1, createdAt: now, updatedAt: now }
  const run = { id: 'task-run-1', taskId: task.id, taskTitle: task.title, taskRevision: 1, trigger: 'manual', status: 'succeeded', scheduledAt: now, startedAt: now, finishedAt: now, snapshot: task, output: '已生成任务图表和报告。', tools: [], charts: [taskChart], artifacts: [taskArtifact, taskFile] }
  let snapshot = { workspaces: [workspace, branch], draftWorkspaceId: 'default', conversations: [{ id: 'conversation-1', workspaceId: 'default', title: '当前经营会话', turnCount: 1, createdAt: now, updatedAt: now }], current: { id: 'conversation-1', workspaceId: 'default', title: '当前经营会话', turnCount: 1, createdAt: now, updatedAt: now, turns: [{ question: '展示经营分析结果', answer: '已生成分析报告。', tools: [], finished: true, charts: [a], artifacts: [image, file, artifactA] }] } }
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
  const drawing = canvas.getContext('2d'); drawing.fillStyle = '#edf3ff'; drawing.fillRect(0, 0, 320, 180); drawing.fillStyle = '#2344a6'; drawing.font = '22px sans-serif'; drawing.fillText('销售摘要：+12%', 25, 90)
  const dataUrl = canvas.toDataURL('image/png')
  window.__resets = 0; window.__artifactActions = []; window.__artifactFilters = []
  window.shopDesktop = {
    history: async () => clone(snapshot), onEvent: () => () => {},
    reset: async () => { window.__resets++; snapshot = { ...snapshot, current: undefined }; return clone(snapshot) },
    selectWorkspace: async (id) => { snapshot.draftWorkspaceId = id; window.__selectedWorkspace = id; return clone(snapshot) },
    openConversation: async () => clone(snapshot), pickWorkspace: async () => null, send: async () => {}, cancel: async () => {},
    data: { listWorkbooks: async () => ({ ok: true, data: [] }) },
    tasks: { list: async () => clone([task]), runs: async () => clone([run]), onEvent: () => () => {} },
    artifacts: {
      list: async (filter) => { window.__artifactFilters.push(clone(filter)); return clone(filter.conversationId === 'conversation-1' ? [image, file, artifactA, artifactB] : []) },
      chart: async (id) => clone(({ 'artifact-a': a, 'artifact-b': b, 'task-artifact': taskChart })[id] ?? null),
      preview: async () => ({ mimeType: 'image/png', dataUrl }),
      open: async (id) => { window.__artifactActions.push(['open', id]) },
      reveal: async (id) => { window.__artifactActions.push(['reveal', id]) },
      save: async (id) => { window.__artifactActions.push(['save', id]); return true },
    },
  }
})
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const published = page.locator('.desktop-chat-layout [aria-label="助手生成的图片和文件"]')
  await published.getByRole('button', { name: '放大查看：销售摘要图片', exact: true }).waitFor()
  assert.equal(await published.locator('[data-kind="chart"]').count(), 1)
  assert.equal(await page.locator('.desktop-chat-layout .chat-chart-link').count(), 0, 'published charts should not duplicate the legacy message link')
  await published.locator('[data-kind="file"]').getByRole('button', { name: '打开文件', exact: true }).click()
  await page.waitForFunction(() => window.__artifactActions.some(([action, id]) => action === 'open' && id === 'report'))
  await page.screenshot({ path: join(output, 'chat-artifacts.png'), fullPage: true })
  console.log('PASS: generated image/file/chart controls are mounted in real assistant messages and published charts do not render duplicate links')

  await page.getByRole('button', { name: '分析图表', exact: true }).click()
  await page.locator('.dianzhi-chart-library').filter({ hasText: '2 张' }).waitFor()
  await page.getByRole('combobox', { name: /会话图表/ }).click()
  assert.equal(await page.getByRole('option').count(), 2, 'chart_ready plus a persisted chart artifact must deduplicate by chartId')
  await page.getByRole('option', { name: /历史登记趋势 B/ }).click()
  await page.locator('.dianzhi-chart-intro h1').filter({ hasText: '历史登记趋势 B' }).waitFor()
  assert.equal(await page.evaluate(() => window.__resets), 0)
  assert.ok(await page.locator('[aria-label="本次会话生成的图片和文件"] [data-kind="file"]').count() > 0)
  await page.screenshot({ path: join(output, 'conversation-gallery.png'), fullPage: true })
  console.log('PASS: chart gallery loads persisted chart payloads, deduplicates sources, keeps the conversation, and includes static generated files')

  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '记录', exact: true }).click()
  const taskOutput = page.locator('.dianzhi-task-run [aria-label="助手生成的图片和文件"]')
  await taskOutput.locator('[data-kind="chart"]').getByRole('button', { name: '查看图表', exact: true }).click()
  await page.getByRole('button', { name: '在分析图表中查看', exact: true }).click()
  await page.locator('.dianzhi-chart-intro h1').filter({ hasText: '湖滨任务趋势 C' }).waitFor()
  assert.equal(await page.evaluate(() => window.__resets), 0, 'viewing a task chart must preserve the current chat')
  await page.locator('[aria-label="本次会话生成的图片和文件"]').getByText('湖滨任务报告', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'task-chart-handoff.png'), fullPage: true })
  await page.locator('.dianzhi-chart-plot').focus(); await page.keyboard.press('Home')
  await page.locator('.dianzhi-chart-selection').getByRole('button', { name: '询问助手', exact: true }).click()
  await page.waitForFunction(() => window.__selectedWorkspace === 'branch')
  assert.equal(await page.evaluate(() => window.__resets), 1, 'asking about another workspace must create its own conversation')
  assert.equal(await page.locator('#desktop-assistant [aria-label="待发送的数据引用"] > ul > li').count(), 1)
  await page.setViewportSize({ width: 720, height: 900 })
  await page.locator('[data-slot="sheet-content"] #desktop-assistant').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(errors, [])
  console.log('PASS: task outputs render, full task chart payload opens correctly, cross-workspace questioning isolates context, and narrow assistant has no horizontal overflow')
  console.log('Screenshots:', output)
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png'), fullPage: true })
  throw error
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
