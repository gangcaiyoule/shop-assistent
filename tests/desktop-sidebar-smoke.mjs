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
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, timezoneId: 'Asia/Tokyo', permissions: ['clipboard-read', 'clipboard-write'] })
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
await page.addInitScript(() => {
  const revision = 'a'.repeat(64)
  const sheet = { sheetId: 'sales', name: '销售明细', headerRow: 1, rowCount: 120, columnCount: 4 }
  const tailSheet = { ...sheet, sheetId: 'tail', name: '跨页边界', rowCount: 41 }
  const workbook = { fileId: 'store', fileName: '11月经营数据.xlsx', importedAt: '2026-11-29T00:00:00Z', revision, sheets: [sheet, tailSheet] }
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
  window.__attachmentPicks = 0
  window.__imageActions = []
  const attached = new Map()
  const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 270
  const imageContext = canvas.getContext('2d'); imageContext.fillStyle = '#f3f6fb'; imageContext.fillRect(0, 0, 480, 270)
  imageContext.fillStyle = '#253146'; imageContext.font = '24px sans-serif'; imageContext.fillText('门店经营截图', 30, 55)
  imageContext.font = '16px sans-serif'; imageContext.fillText('销售额 17,820 元', 30, 100)
  imageContext.fillStyle = '#1447e6'; for (let i = 0; i < 6; i++) imageContext.fillRect(30 + i * 65, 220 - i * 18, 35, 20 + i * 18)
  const imageData = canvas.toDataURL('image/png')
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
      if (window.__rejectNext) { window.__rejectNext = false; throw new Error('引用的数据已修改，请重新选择后提问。') }
      window.__sent.push(clone({ runId, question, context, options }))
      if (window.__holdAcceptance) await new Promise((done) => { window.__releaseAcceptance = done })
      if (!snapshot.current) {
        snapshot.current = { id: crypto.randomUUID(), workspaceId: snapshot.draftWorkspaceId, title: question, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), turnCount: 0, turns: [] }
        const { turns: _turns, ...summary } = snapshot.current
        listeners.forEach((listener) => listener(runId, { type: 'conversation_started', conversation: clone(summary) }))
      }
      const turn = { question, answer: '', tools: [], finished: false, context, options, attachments: (options.attachmentIds ?? []).map((id) => attached.get(id)) }
      snapshot.current.turns.push(turn)
      snapshot.current.turnCount += 1
      listeners.forEach((listener) => listener(runId, { type: 'message_accepted', attachments: clone(turn.attachments), options: clone(options) }))
      if (window.__holdReply) await new Promise((done) => { window.__releaseReply = done })
      turn.answer = '已核对所有引用。'; turn.finished = true
      listeners.forEach((listener) => listener(runId, { type: 'assistant_delta', text: turn.answer }))
    },
    cancel: async () => {},
    tasks: { list: async () => clone([task]), runs: async () => clone([run]), onEvent: () => () => {}, save: async (input) => { window.__savedTask = clone(input); return { ...clone(input), id: 'saved-task' } } },
    attachments: {
      add: async (input) => {
        window.__uploads.push(clone(input))
        const excel = input.name.endsWith('.xlsx')
        const record = { id: crypto.randomUUID(), name: input.name, mimeType: input.mimeType, kind: excel ? 'workbook' : 'image', status: 'ready', size: 40, createdAt: new Date().toISOString(), ...(excel ? { sheetCount: 2 } : {}) }
        attached.set(record.id, record)
        return clone(record)
      },
      pick: async () => { window.__attachmentPicks++; return [] },
      preview: async () => imageData,
      copyImage: async (id) => { window.__imageActions.push(['copy', id]) },
      save: async (id) => { window.__imageActions.push(['download', id]); return true },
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
        const currentSheet = input.sheetId === 'tail' ? tailSheet : sheet
        const matching = rows.slice(0, currentSheet.rowCount).filter((row) => (input.filters ?? []).every((filter) => filter.op === 'in' ? filter.value.includes(row.values[filter.columnId]) : true))
        return ok({ revision, sheet: currentSheet, columns, matchedRows: matching.length, choices: { A: [], B: ['梧桐店', '湖滨店'], C: [], D: [] }, rows: matching.slice(input.offset, input.offset + input.limit) })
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
const basket = () => page.getByRole('list', { name: '待发送引用列表', exact: true }).locator('> li')
async function expandReferences(root) {
  const summary = root.getByRole('button', { name: /^已引用 \d+ 段数据/ })
  if (await summary.count() && await summary.getAttribute('data-state') !== 'open') await summary.click()
}
const expandBasket = () => expandReferences(page.locator('#desktop-assistant [aria-label="待发送的数据引用"]'))
const action = (name) => page.locator('.sheet-selection-actions').getByRole('button', { name, exact: true })
async function noOverflow() { assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false) }
async function holdReply() { await page.evaluate(() => { window.__holdReply = true }) }
async function releaseReply() { await page.evaluate(() => { window.__holdReply = false; window.__releaseReply?.() }); await page.getByRole('button', { name: '发送问题', exact: true }).waitFor() }
async function calendarDay(year, month, day) {
  await page.getByRole('button', { name: /^执行日期：/ }).click()
  await page.getByRole('combobox', { name: '选择年份', exact: true }).click()
  await page.getByRole('option', { name: new RegExp(`^${year}(?:年)?$`) }).click()
  await page.getByRole('combobox', { name: '选择月份', exact: true }).click()
  await page.getByRole('option').nth(month - 1).click()
  await page.locator('[data-slot="calendar"]').getByRole('button', { name: new RegExp(`${year}年${month}月${day}日`) }).click()
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('textbox', { name: '经营问题' }).waitFor()
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await cell(2, 1).waitFor()
  assert.equal(await page.getByRole('button', { name: '询问助手', exact: true }).count(), 0)
  await cell(39, 1).click()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await cell(45, 3).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Control+c')
  await page.waitForFunction(() => document.querySelector('.sheet-status-message')?.textContent.includes('已复制 7 行'))
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).split('\n').length, 7)
  await action('询问助手').click()
  assert.match(await basket().first().innerText(), /A39:C45/)
  await basket().first().getByRole('button', { name: /^查看引用详情/ }).click()
  await page.getByText('表格引用', { exact: true }).waitFor()
  assert.match(await page.locator('[data-slot="popover-content"]').innerText(), /A39:C45/)
  await page.keyboard.press('Escape')
  await cell(50, 2).click()
  await action('询问助手').click()
  await cell(50, 2).click()
  await action('询问助手').click()
  await expandBasket()
  assert.equal(await basket().count(), 2)
  await page.getByRole('textbox', { name: '经营问题' }).fill('比较这两段数据。')
  const resize = page.getByRole('separator', { name: '调整助手栏宽度', exact: true })
  await resize.focus(); await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => Number(localStorage.getItem('shop.layout.assistantWidth')) > 0)
  const initialWidth = await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth)
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  await expandBasket()
  assert.equal(await basket().count(), 2)
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '比较这两段数据。')
  assert.ok(Math.abs(await page.locator('#desktop-assistant').evaluate((node) => node.clientWidth) - initialWidth) < 3)
  await page.screenshot({ path: join(output, 'data-references.png'), fullPage: true })
  await page.locator('input[aria-label="选择聊天附件"]').setInputFiles([
    { name: '门店参考图.png', mimeType: 'image/png', buffer: Buffer.from('image fixture') },
    { name: '经营明细与渠道对比及补充说明的长文件名.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('workbook fixture') },
  ])
  await page.getByRole('button', { name: '预览图片 门店参考图.png', exact: true }).waitFor()
  assert.equal(await page.locator('[aria-label="本轮附件"] [data-slot="attachment"]').first().evaluate((node) => getComputedStyle(node).borderTopColor), 'rgb(229, 229, 229)')
  await page.screenshot({ path: join(output, 'mixed-draft-1440.png'), fullPage: true })
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.locator('[data-slot="sheet-content"] #desktop-assistant').waitFor()
  await noOverflow(); await page.screenshot({ path: join(output, 'mixed-draft-1024.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '移除 门店参考图.png', exact: true }).click()
  await page.getByRole('button', { name: '移除 经营明细与渠道对比及补充说明的长文件名.xlsx', exact: true }).click()
  await page.getByLabel('本轮附件').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.__sent.length), 0, 'removing attachments must not submit the composer')
  await holdReply()
  await page.evaluate(() => { window.__holdAcceptance = true })
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 1)
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '比较这两段数据。', 'before acceptance the draft is retained')
  await cell(48, 2).click(); await action('询问助手').click()
  await expandBasket()
  assert.equal(await basket().count(), 3)
  await page.keyboard.press('Escape')
  await page.evaluate(() => { window.__holdAcceptance = false; window.__releaseAcceptance() })
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="经营问题"]').value === '')
  await expandBasket()
  assert.equal(await basket().count(), 1, 'acceptance consumes only the two submitted IDs and keeps the newly added reference')
  assert.match(await basket().innerText(), /B48/)
  await basket().getByRole('button', { name: /^移除引用/ }).click()
  assert.equal(await basket().count(), 0)
  await expandReferences(page.locator('#desktop-assistant .question-message [aria-label="提问引用的数据"]').last())
  assert.equal(await page.getByRole('list', { name: '消息引用列表', exact: true }).last().locator('> li').count(), 2)
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '')
  const sent = await page.evaluate(() => window.__sent[0])
  assert.equal(sent.options.references[0].context.range, 'A39:C45')
  assert.equal(sent.options.references[0].revision, 'a'.repeat(64))
  assert.deepEqual(sent.options.workbookIds, ['store'])
  await releaseReply()
  console.log('PASS: explicit paging plus Shift, clipboard, shadcn reference details, deduplication, dock persistence, and clearing only accepted inputs')

  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await cell(81, 3).click()
  await page.keyboard.press('ArrowDown')
  assert.equal(await cell(82, 3).count(), 0, 'plain arrows stop at the page boundary')
  await page.keyboard.press('Shift+ArrowDown')
  await cell(82, 3).waitFor()
  assert.equal(await cell(82, 3).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('F2'); await page.locator('.sheet-inline-input').waitFor(); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await cell(40, 1).scrollIntoViewIfNeeded()
  const start = await cell(40, 1).boundingBox()
  const viewport = await page.locator('.data-grid-scroll').boundingBox()
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down(); await page.mouse.move(start.x + start.width / 2, viewport.y + viewport.height - 2, { steps: 8 })
  await page.waitForTimeout(180); await page.mouse.up()
  assert.equal(await cell(42, 1).count(), 0, 'dragging at bottom must not turn the page')
  await page.getByRole('button', { name: '跨页边界', exact: true }).click()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await cell(42, 1).waitFor()
  const only = await cell(42, 1).boundingBox()
  const last = await cell(42, 4).boundingBox()
  await page.mouse.move(only.x + 8, only.y + only.height / 2); await page.mouse.down()
  await page.mouse.move(last.x + last.width / 2, only.y + only.height / 2, { steps: 10 })
  await page.waitForTimeout(180); await page.mouse.up()
  assert.equal(await cell(42, 1).count(), 1, 'horizontal drag in a one-row second page must not turn to the previous page')
  assert.equal(await cell(41, 1).count(), 0)
  await action('询问助手').click()
  assert.match(await basket().first().innerText(), /A42:D42/)
  console.log('PASS: page-local edge dragging, the one-row final-page regression, explicit Shift keyboard navigation, and F2/Escape editing')

  await page.getByRole('button', { name: '分析图表', exact: true }).click()
  await page.locator('.dianzhi-chart-plot canvas').waitFor()
  await page.locator('.dianzhi-chart-plot').focus(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+ArrowRight')
  await page.screenshot({ path: join(output, 'chart-selection-floating.png'), fullPage: true })
  await page.getByRole('toolbar', { name: '图表选区操作' }).getByRole('button', { name: '询问助手', exact: true }).click()
  await expandBasket()
  assert.equal(await basket().count(), 2)
  await page.screenshot({ path: join(output, 'chart-and-assistant.png'), fullPage: true })
  await basket().last().getByRole('button', { name: /^查看引用详情/ }).click()
  await page.getByRole('region', { name: '图表引用数据预览' }).waitFor()
  assert.equal(await page.getByRole('region', { name: '图表引用数据预览' }).locator('tbody tr').count(), 4)
  await page.keyboard.press('Escape')
  const chartSelection = await page.locator('.dianzhi-chart-status').innerText()
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  assert.equal(await page.locator('.dianzhi-chart-status').innerText(), chartSelection)
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.equal(await page.locator('.dianzhi-chart-status').innerText(), chartSelection)
  await expandBasket()
  assert.equal(await basket().count(), 2)
  await page.getByRole('textbox', { name: '经营问题' }).fill('分析这些数据。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 2)
  assert.equal(await basket().count(), 0)
  const chartRef = await page.evaluate(() => window.__sent[1].options.references.find((reference) => reference.kind === 'chart'))
  assert.equal(chartRef.rows.length, 4)
  assert.deepEqual([...new Set(chartRef.rows.map((row) => row.date))], ['2026-11-26', '2026-11-27'])
  await page.screenshot({ path: join(output, 'chart-references.png'), fullPage: true })
  await page.setViewportSize({ width: 720, height: 900 })
  await page.locator('[data-slot="sheet-content"] #desktop-assistant').waitFor()
  await page.getByRole('textbox', { name: '经营问题' }).fill('保留这条草稿。')
  await noOverflow(); await page.screenshot({ path: join(output, 'narrow-assistant.png'), fullPage: true })
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '保留这条草稿。')
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '诊断对话', exact: true }).click()
  await page.getByRole('textbox', { name: '经营问题' }).fill('')
  console.log('PASS: chart reference previews, sent history, and narrow Sheet composer persistence')

  await page.getByRole('textbox', { name: '经营问题' }).evaluate((node) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], '门店截图.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: transfer }))
  })
  await page.locator('[aria-label="本轮附件"]').getByRole('button', { name: '预览图片 门店截图.png', exact: true }).click()
  await page.getByRole('dialog', { name: '门店截图.png', exact: true }).waitFor()
  const fullImage = page.getByRole('dialog').locator('img')
  assert.equal(await fullImage.evaluate((node) => getComputedStyle(node).objectFit), 'contain')
  await fullImage.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '复制图片', exact: true }).click()
  await page.waitForFunction(() => window.__imageActions.length === 1)
  await page.getByRole('group', { name: '图片操作 门店截图.png', exact: true }).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: '下载图片', exact: true }).click()
  await page.waitForFunction(() => window.__imageActions.length === 2)
  assert.deepEqual(await page.evaluate(() => window.__imageActions.map(([action]) => action)), ['copy', 'download'])
  await noOverflow(); await page.keyboard.press('Escape')
  assert.equal(await page.locator('[aria-label="本轮附件"]').getByRole('button', { name: '预览图片 门店截图.png', exact: true }).evaluate((node) => node === document.activeElement), true)
  await page.locator('input[aria-label="选择聊天附件"]').setInputFiles({ name: '本周销售.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('workbook fixture') })
  await page.locator('[aria-label="本轮附件"]').getByText(/Excel · 2 张工作表/).waitFor()
  assert.equal(await page.getByRole('button', { name: /确认导入/ }).count(), 0)
  const composerTools = page.getByRole('button', { name: '对话工具', exact: true })
  await composerTools.click()
  const webSearch = page.getByRole('menuitemcheckbox', { name: '联网搜索', exact: true })
  assert.equal(await webSearch.getAttribute('aria-checked'), 'true')
  await webSearch.click()
  assert.equal(await webSearch.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await holdReply(); await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 3)
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  assert.equal(await page.locator('[aria-label="本轮附件"]').count(), 0, 'accepted files leave the composer during streaming')
  await page.locator('.question-message').last().getByRole('button', { name: '预览图片 门店截图.png', exact: true }).click()
  await page.getByRole('dialog', { name: '门店截图.png', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'image-preview.png'), fullPage: true })
  await page.getByRole('button', { name: '关闭图片预览', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__removed.length), 2, 'only the two explicitly removed draft files were deleted; accepted files remain')
  await releaseReply()
  const multimodal = await page.evaluate(() => window.__sent[2])
  assert.equal(multimodal.options.attachmentIds.length, 2)
  assert.equal(multimodal.options.webEnabled, false)
  assert.match(multimodal.question, /图片、文件或数据/)
  await page.getByRole('textbox', { name: '经营问题' }).fill('继续分析刚才那张图。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.__sent.length === 4)
  const followup = await page.evaluate(() => window.__sent[3])
  assert.equal(followup.options.attachmentIds, undefined, 'no pending attachments should not explicitly revoke accepted conversation inputs')
  assert.equal(followup.options.references, undefined)
  console.log('PASS: pasted image galleries, accessible full-image Dialog, raw Excel attachment cards, accepted streaming snapshots, and follow-up inheritance intent')

  await page.locator('input[aria-label="选择聊天附件"]').setInputFiles({ name: '待重试.png', mimeType: 'image/png', buffer: Buffer.from('image fixture') })
  await page.getByRole('textbox', { name: '经营问题' }).fill('未接受时保留我的问题。')
  await page.evaluate(() => { window.__rejectNext = true })
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('textbox', { name: '经营问题' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="经营问题"]').disabled)
  assert.equal(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), '未接受时保留我的问题。')
  assert.equal(await page.locator('[aria-label="本轮附件"]').getByRole('button', { name: '预览图片 待重试.png', exact: true }).count(), 1)
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '更多操作：湖滨店巡检', exact: true }).click()
  await page.getByRole('menuitem', { name: '记录', exact: true }).click()
  await page.locator('.dianzhi-task-run').getByRole('button', { name: '询问助手', exact: true }).click()
  await page.waitForFunction(() => window.__selectedWorkspace === 'branch')
  assert.match(await page.getByRole('textbox', { name: '经营问题' }).inputValue(), /湖滨店的外卖订单/)
  assert.equal(await page.locator('[aria-label="本轮附件"]').count(), 0)
  await page.getByRole('button', { name: '收起助手', exact: true }).click()
  console.log('PASS: pre-acceptance validation keeps the draft, and cross-workspace task analysis clears unrelated pending inputs')

  await page.setViewportSize({ width: 440, height: 900 })
  await page.getByRole('button', { name: '返回任务', exact: true }).click()
  await page.getByRole('button', { name: '新建定时任务', exact: true }).click()
  await page.getByRole('textbox', { name: '任务名称', exact: true }).fill('纽约单次检查')
  await page.getByRole('textbox', { name: '任务内容', exact: true }).fill('核对门店文件。')
  await page.getByRole('combobox', { name: '重复方式', exact: true }).click()
  await page.getByRole('option', { name: '仅一次', exact: true }).click()
  await page.getByLabel('时区', { exact: true }).fill('America/New_York')
  await page.getByRole('button', { name: /^执行日期：/ }).focus(); await page.keyboard.press('Enter')
  await page.getByText('选择执行日期', { exact: true }).waitFor()
  await noOverflow(); await page.screenshot({ path: join(output, 'calendar-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await calendarDay(2027, 3, 14)
  await page.locator('#task-once-time').fill('02:30')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.locator('#task-once-at-error').filter({ hasText: /不存在/ }).waitFor()
  await calendarDay(2027, 1, 15)
  await page.locator('#task-once-time').fill('00:30')
  await page.getByRole('button', { name: '保存任务', exact: true }).click()
  await page.waitForFunction(() => !!window.__savedTask)
  assert.equal(await page.evaluate(() => window.__savedTask.schedule.at), '2027-01-15T05:30:00.000Z')
  assert.equal(await page.evaluate(() => window.__savedTask.timezone), 'America/New_York')
  await noOverflow()
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).waitFor()
  assert.equal(await page.locator('.workspace-picker-popover').count(), 0, 'new conversations should show the home page without opening the workspace picker')
  assert.ok(await page.getByRole('heading', { name: '今天想了解店里的什么情况？' }).isVisible())
  assert.equal(await page.locator('.workspace-picker-path').count(), 0)
  const question = page.getByRole('textbox', { name: '经营问题' })
  const send = page.getByRole('button', { name: '发送问题', exact: true })
  assert.equal(await question.getAttribute('placeholder'), '问问店里的经营情况…')
  assert.equal(await send.isDisabled(), true)
  await noOverflow()
  await page.screenshot({ path: join(output, 'home-chat-narrow.png'), fullPage: true, animations: 'disabled' })
  await composerTools.press('Enter')
  await page.getByRole('menuitem', { name: '添加图片或 Excel 附件', exact: true }).press('Enter')
  await page.waitForFunction(() => window.__attachmentPicks === 1)
  assert.equal(await send.isDisabled(), true)
  const selectedWorkspace = (await page.evaluate(() => window.shopDesktop.history())).draftWorkspaceId
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).click()
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).waitFor()
  await page.keyboard.press('Control+n')
  await page.waitForFunction(() => !document.querySelector('.workspace-picker-popover'))
  assert.equal((await page.evaluate(() => window.shopDesktop.history())).draftWorkspaceId, selectedWorkspace)
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).click()
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.locator('.desktop-chat-heading').click()
  await page.screenshot({ path: join(output, 'home-chat.png'), fullPage: true, animations: 'disabled' })
  const example = '这周哪些商品卖少了？'
  await page.getByRole('button', { name: example, exact: true }).click()
  assert.equal(await question.inputValue(), example)
  assert.equal(await question.evaluate((node) => document.activeElement === node), true)
  assert.equal(await send.isEnabled(), true)
  await page.screenshot({ path: join(output, 'home-chat-ready.png'), fullPage: true, animations: 'disabled' })
  await question.press('End')
  await question.press('Shift+Enter')
  assert.equal(await question.inputValue(), example + '\n')
  assert.equal(await page.evaluate(() => window.__sent.length), 4)
  await question.press('Enter')
  await page.waitForFunction(() => window.__sent.length === 5)
  assert.equal(await page.evaluate(() => window.__sent[4].question), example)
  assert.equal(await page.evaluate(() => window.__sent[4].options.workbookIds), undefined, 'a new conversation must not automatically authorize the only old workbook in the global library')
  assert.deepEqual(errors, [])
  console.log('PASS: Chinese Calendar keyboard access, 440px layout, task timezone independent of browser timezone, and DST-invalid time validation')
  console.log('PASS: chat home at narrow and wide widths, keyboard attachment picker, draft suggestions and keyboard sending')
  console.log('Screenshots:', output)
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png'), fullPage: true })
  console.error('Page errors:', errors)
  throw error
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
