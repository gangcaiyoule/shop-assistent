import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'output', 'sidebar-smoke')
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
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] })
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
await page.addInitScript(() => {
  const revision = 'a'.repeat(64)
  const sheet = { sheetId: 'sales', name: '销售明细', headerRow: 1, rowCount: 120, columnCount: 4 }
  const workbook = { fileId: 'store', fileName: '11月经营数据.xlsx', importedAt: '2026-11-29T00:00:00Z', revision, sheets: [sheet] }
  const columns = [{ id: 'A', label: '日期', kind: 'date' }, { id: 'B', label: '门店', kind: 'text' }, { id: 'C', label: '销售额', kind: 'number' }, { id: 'D', label: '订单数', kind: 'number' }]
  const rows = Array.from({ length: 120 }, (_, i) => ({ excelRow: i + 2, values: { A: `2026-11-${String(i % 28 + 1).padStart(2, '0')}`, B: i % 2 ? '湖滨店' : '梧桐店', C: (i + 1) * 100, D: i + 10 } }))
  const chart = { chartId: 'chart-sales', spec: { resultId: 'query-sales', type: 'line', title: '最近三天销售额', xKey: 'date', yKey: 'revenue', seriesKey: 'shop' }, result: {
    resultId: 'query-sales', columns: [{ key: 'date', label: '日期', kind: 'date' }, { key: 'revenue', label: '销售额', kind: 'number', unit: '元' }, { key: 'shop', label: '门店', kind: 'text' }],
    rows: [{ date: '2026-11-26', revenue: 1000, shop: '梧桐店' }, { date: '2026-11-27', revenue: 1200, shop: '梧桐店' }, { date: '2026-11-28', revenue: 900, shop: '梧桐店' }, { date: '2026-11-26', revenue: 800, shop: '湖滨店' }, { date: '2026-11-27', revenue: 1000, shop: '湖滨店' }, { date: '2026-11-28', revenue: 1100, shop: '湖滨店' }],
    sources: [{ fileId: 'store', sheetId: 'sales', range: 'A2:D121' }], revisions: { store: revision }, scope: '全部门店' }, }
  const workspace = { id: 'default', name: '默认工作区', path: 'C:\\fixtures', isDefault: true, available: true }
  let snapshot = { workspaces: [workspace, { ...workspace, id: 'branch', name: '湖滨店', isDefault: false, path: 'C:\\fixtures\\branch' }], draftWorkspaceId: 'default', conversations: [], current: { id: 'conversation-1', workspaceId: 'default', title: '经营数据分析', createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z', turnCount: 1, turns: [{ question: '绘制销售额', answer: '图表已生成。', tools: [], finished: true, charts: [chart] }] } }
  snapshot.conversations = [{ ...snapshot.current, turns: undefined }]
  const clone = (value) => structuredClone(value)
  const ok = (data) => ({ ok: true, data: clone(data) })
  const listeners = []
  window.__sent = []
  window.__reads = []
  window.__uploads = []
  window.__removed = []
  const attached = new Map()
  const imageData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII='
  const task = { id: 'task-1', revision: 1, title: '湖滨店巡检', prompt: '检查经营数据中的机会。', workspaceId: 'branch', schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: true, webEnabled: true, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z', nextRunAt: '2026-11-30T01:00:00Z' }
  const run = { id: 'run-1', taskId: task.id, taskRevision: 1, taskTitle: task.title, trigger: 'manual', status: 'succeeded', scheduledAt: task.createdAt, startedAt: task.createdAt, finishedAt: task.updatedAt, snapshot: task, output: '湖滨店的外卖订单增长明显，建议检查出餐速度。', tools: [] }
  window.shopDesktop = {
    history: async () => clone(snapshot),
    reset: async () => { snapshot = { ...snapshot, current: undefined }; return clone(snapshot) },
    openConversation: async () => clone(snapshot),
    pickWorkspace: async () => null,
    selectWorkspace: async (id) => { snapshot.draftWorkspaceId = id; window.__selectedWorkspace = id; return clone(snapshot) },
    onEvent: (listener) => { listeners.push(listener); return () => listeners.splice(listeners.indexOf(listener), 1) },
    send: async (runId, question, context, options) => {
      window.__sent.push(clone({ runId, question, context, options }))
      const turn = { question, answer: '已核对所有引用。', tools: [], finished: true, context, options, attachments: (options.attachmentIds ?? []).map((id) => attached.get(id)) }
      snapshot.current.turns.push(turn)
      snapshot.current.turnCount += 1
      listeners.forEach((listener) => listener(runId, { type: 'assistant_delta', text: turn.answer }))
    },
    cancel: async () => {},
    tasks: { list: async () => clone([task]), runs: async () => clone([run]), onEvent: () => () => {} },
    attachments: {
      add: async (input) => {
        window.__uploads.push(clone(input))
        const excel = input.name.endsWith('.xlsx')
        const record = { id: crypto.randomUUID(), name: input.name, mimeType: input.mimeType, kind: excel ? 'workbook' : 'image', status: excel ? 'needs_confirmation' : 'ready', size: 40, createdAt: new Date().toISOString(), ...(excel ? { preview: { previewId: 'draft-preview', fileName: input.name, sizeBytes: 40, sheets: [sheet] } } : {}) }
        attached.set(record.id, record)
        return clone(record)
      },
      pick: async () => [],
      preview: async () => imageData,
      remove: async (id) => { window.__removed.push(id); attached.delete(id) },
      confirmWorkbook: async (id, sheets) => {
        if (!sheets.length) throw new Error('Select a worksheet')
        const record = { ...attached.get(id), status: 'ready', workbook }
        delete record.preview
        attached.set(id, record)
        return clone(record)
      },
    },
    data: {
      listWorkbooks: async () => ok([workbook]),
      readSheetPage: async (input) => {
        window.__reads.push(clone(input))
        await new Promise((done) => setTimeout(done, 40))
        const matching = rows.filter((row) => (input.filters ?? []).every((filter) => filter.op === 'in' ? filter.value.includes(row.values[filter.columnId]) : true))
        return ok({ revision, sheet, columns, matchedRows: matching.length, choices: { A: [], B: ['梧桐店', '湖滨店'], C: [], D: [] }, rows: matching.slice(input.offset, input.offset + input.limit) })
      },
      readRange: async (input) => {
        const numbers = input.range.match(/\d+/g).map(Number)
        return ok({ revision, sheet, columns, rows: rows.filter((row) => row.excelRow >= numbers[0] && row.excelRow <= (numbers[1] ?? numbers[0])) })
      },
      saveSheet: async (input) => { for (const edit of input.edits) rows.find((row) => row.excelRow === edit.row).values[edit.columnId] = edit.value; return ok(workbook) },
      pickWorkbook: async () => ok(null), discardPreview: async () => ok(null),
      previewSheet: async () => ok({ revision, sheet, columns, rows: rows.slice(0, 4) }),
    },
  }
})
const cell = (row, column) => page.locator(`[data-grid-row="${row}"][data-grid-column="${column}"]`)
const basket = () => page.locator('#desktop-assistant [aria-label="待发送的数据引用"] li')
const action = (name) => page.locator('.sheet-selection-actions').getByRole('button', { name, exact: true })
async function noOverflow() { assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false) }
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('textbox', { name: '经营问题' }).waitFor()
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await cell(2, 1).waitFor()
  assert.equal(await page.getByRole('button', { name: '询问助手', exact: true }).count(), 0)
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  await page.locator('#desktop-assistant').waitFor()
  await page.getByRole('button', { name: '收起助手', exact: true }).click()

  await cell(39, 1).click()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await cell(45, 3).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Control+c')
  await page.waitForFunction(() => document.querySelector('.sheet-status-message')?.textContent.includes('已复制 7 行'))
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied.split('\n').length, 7)
  assert.ok(copied.split('\n').every((row) => row.split('\t').length === 3))
  await action('询问助手').click()
  assert.match(await basket().first().innerText(), /A39:C45/)
  assert.equal(await page.evaluate(() => window.__sent.length), 0)
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).evaluate((node) => node === document.activeElement), true)
  await cell(50, 2).click()
  await action('询问助手').click()
  assert.equal(await basket().count(), 2)
  await cell(50, 2).click()
  await action('询问助手').click()
  assert.equal(await basket().count(), 2, 'duplicate source selection must be deduplicated')
  await page.getByRole('textbox', { name: '经营问题' }).fill('比较这两段数据。')
  const resize = page.getByRole('separator', { name: '调整助手栏宽度', exact: true })
  await resize.focus()
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => Number(localStorage.getItem('shop.layout.assistantWidth')) > 0)
  const initialWidth = await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth)
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.equal(await basket().count(), 2)
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '比较这两段数据。')
  assert.ok(Math.abs(await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth) - initialWidth) < 3)
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 1)
  const sent = await page.evaluate(() => window.__sent[0])
  assert.equal(sent.options.references.length, 2)
  assert.equal(sent.options.references[0].context.range, 'A39:C45')
  assert.equal(sent.options.references[0].revision, 'a'.repeat(64))
  assert.equal(await basket().count(), 2, 'references remain visible for follow-up')
  await page.screenshot({ path: join(output, 'data-references.png'), fullPage: true })
  console.log('PASS: cross-page Shift selection, multiple deduplicated references, composer focus, close/reopen, and explicit send options')

  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await cell(81, 3).click()
  await page.keyboard.press('Shift+ArrowDown')
  await cell(82, 3).waitFor()
  assert.equal(await cell(82, 3).getAttribute('aria-selected'), 'true')
  assert.equal(await cell(82, 3).evaluate((node) => node === document.activeElement), true)
  await page.keyboard.press('F2')
  const editor = page.locator('.sheet-inline-input')
  await editor.waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await cell(40, 1).scrollIntoViewIfNeeded()
  const start = await cell(40, 1).boundingBox()
  const viewport = await page.locator('.data-grid-scroll').boundingBox()
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2, viewport.y + viewport.height - 3, { steps: 6 })
  await cell(42, 1).waitFor()
  await page.mouse.up()
  await action('询问助手').click()
  assert.match(await basket().last().innerText(), /A40:A(?:4[2-9]|[5-9]\d|1\d\d)/)
  console.log('PASS: keyboard boundary navigation, F2/Escape editing, and pointer drag continue across the 40-row boundary')

  await page.getByRole('button', { name: '分析图表', exact: true }).click()
  assert.equal(await basket().count(), 3)
  await page.locator('.dianzhi-chart-plot canvas').waitFor()
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const plot = await page.locator('.dianzhi-chart-plot').boundingBox()
  const firstX = plot.x + 46 + (plot.width - 60) / 6
  const lastX = plot.x + 46 + (plot.width - 60) * 5 / 6
  const pointY = plot.y + 34 + (plot.height - 70) / 6
  await page.mouse.click(firstX, pointY)
  await page.locator('.dianzhi-chart-selection').filter({ hasText: '梧桐店 · 1 条数据' }).waitFor()
  await page.getByRole('button', { name: '清除图表选区', exact: true }).click()
  await page.mouse.move(firstX, plot.y + plot.height / 2)
  await page.mouse.down()
  await page.mouse.move(lastX, plot.y + plot.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.locator('.dianzhi-chart-selection').filter({ hasText: '6 条数据' }).waitFor()
  await page.getByRole('button', { name: '清除图表选区', exact: true }).click()
  await page.locator('.dianzhi-chart-plot').focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await page.locator('.dianzhi-chart-selection').getByRole('button', { name: '询问助手', exact: true }).click()
  assert.equal(await basket().count(), 4)
  await page.getByRole('textbox', { name: '经营问题' }).fill('分析这两天两家店的变化。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 2)
  const chartRef = await page.evaluate(() => window.__sent[1].options.references.find((reference) => reference.kind === 'chart'))
  assert.equal(chartRef.rows.length, 4)
  assert.deepEqual([...new Set(chartRef.rows.map((row) => row.date))], ['2026-11-26', '2026-11-27'])
  assert.equal(chartRef.sources[0].range, 'A2:D121')
  await noOverflow()
  await page.screenshot({ path: join(output, 'chart-references.png'), fullPage: true })
  console.log('PASS: chart range selection sends actual matching rows, metric fields, series, and original source range')

  await page.setViewportSize({ width: 720, height: 900 })
  await page.locator('[data-slot="sheet-content"] #desktop-assistant').waitFor()
  assert.equal(await basket().count(), 4)
  await noOverflow()
  await page.screenshot({ path: join(output, 'narrow-assistant.png'), fullPage: true })
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.equal(await basket().count(), 4)
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '诊断对话', exact: true }).click()
  await page.getByRole('textbox', { name: '经营问题' }).evaluate((node) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], '门店截图.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: transfer }))
  })
  await page.locator('[aria-label="本轮附件"]').getByText('门店截图.png', { exact: true }).waitFor()
  await page.locator('input[aria-label="选择聊天附件"]').setInputFiles({ name: '本周销售.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('workbook fixture') })
  await page.getByRole('button', { name: '确认导入 1 张工作表', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '发送问题', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: '确认导入 1 张工作表', exact: true }).click()
  await page.getByRole('button', { name: '联网已开启', exact: true }).click()
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 3)
  const multimodal = await page.evaluate(() => window.__sent[2])
  assert.equal(multimodal.options.attachmentIds.length, 2)
  assert.equal(multimodal.options.webEnabled, false)
  assert.match(multimodal.question, /附件/)
  await page.locator('.question-bubble img[alt="门店截图.png"]').waitFor()
  await page.getByRole('button', { name: '移除 门店截图.png', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__removed.length), 0, 'removing sent attachments must preserve their history records')
  console.log('PASS: image clipboard input, Excel preview/header confirmation, attachment-only send, web toggle, and immutable message attachments')
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '记录', exact: true }).click()
  await page.locator('.dianzhi-task-run').getByRole('button', { name: '询问助手', exact: true }).click()
  await page.waitForFunction(() => window.__selectedWorkspace === 'branch')
  assert.match(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), /湖滨店的外卖订单/)
  assert.equal(await basket().count(), 0, 'cross-workspace task analysis must clear unrelated references')
  assert.equal(await page.locator('[aria-label="本轮附件"]').count(), 0)
  assert.equal(await page.evaluate(() => window.__sent.length), 3, 'asking about a task result should only prepare a draft')
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '诊断对话', exact: true }).click()
  console.log('PASS: task results open the global assistant in their own workspace without sending or leaking references')
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('[aria-label="待发送的数据引用"] li').count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS: narrow Sheet, no overflow, and clearing pending references when starting a new conversation')
  console.log('Screenshots:', output)
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png'), fullPage: true })
  console.error('Selection state:', await page.locator('.dianzhi-chart-selection').allTextContents())
  throw error
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
