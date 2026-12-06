import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createDataTools } from '../desktop-dist/data-tools.mjs'

async function setup(t) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-references-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  return { profile, store: createWorkbookStore(profile) }
}
async function imported(store, file) {
  const preview = await store.pickWorkbook(file)
  return store.commitImport({ previewId: preview.previewId, sheets: preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.headerRow })) })
}
const invoke = async (tools, name, input) => {
  const reply = await tools.find((tool) => tool.name === name).handler(input)
  return { isError: reply.isError, ...JSON.parse(reply.content[0].text) }
}

test('multiple workbooks and separate selections retain row IDs, ranges, filters and original Excel row numbers', async (t) => {
  const { profile, store } = await setup(t)
  const file = join(profile, 'pages.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('日销售')
  sheet.addRow(['日期', '品类', '金额'])
  for (let i = 1; i <= 450; i++) sheet.addRow([i < 250 ? '2026-11-01' : '2026-11-02', i === 2 ? '其他' : '目标', i])
  await workbook.xlsx.writeFile(file)
  const first = await imported(store, file)
  const second = await imported(store, file)
  const ref = { fileId: first.fileId, sheetId: first.sheets[0].sheetId }
  const references = [
    { id: 'cross-page', kind: 'table', context: { ...ref, range: 'A2:C451', rowIds: [2, 3, 451], filters: [{ columnId: 'B', op: 'eq', value: '目标' }], revision: first.revision } },
    { id: 'second-range', kind: 'table', context: { ...ref, range: 'A3:C4', rowIds: [3, 4] } },
    { id: 'second-file', kind: 'table', context: { fileId: second.fileId, sheetId: second.sheets[0].sheetId, range: 'A2:C2' } },
  ]
  const { tools } = await createDataTools(store, [], new AbortController().signal, () => {}, references)
  const ambiguous = await invoke(tools, 'query_table', { fileId: first.fileId, metric: { op: 'sum', columnId: 'C' } })
  assert.equal(ambiguous.isError, true)
  assert.match(JSON.stringify(ambiguous), /referenceId/)
  const selected = await invoke(tools, 'query_table', { referenceId: 'cross-page', metric: { op: 'sum', columnId: 'C' } })
  assert.equal(selected.matchedRows, 2)
  assert.equal(selected.sample[0].value, 451)
  assert.match(selected.scope, /目标/)
  assert.deepEqual(selected.sources.map((source) => source.range), ['A2:C2', 'A451:C451'])
  const narrow = await invoke(tools, 'read_range', { referenceId: 'cross-page', range: 'C2:C451' })
  assert.equal(narrow.rowCount, 2)
  assert.deepEqual(narrow.rows.map((row) => row.excelRow), [2, 451])
  const period = await invoke(tools, 'compare_periods', { referenceId: 'cross-page', dateColumnId: 'A', valueColumnId: 'C', baseline: { from: '2026-11-01', to: '2026-11-01' }, current: { from: '2026-11-02', to: '2026-11-02' } })
  assert.equal(period.comparison.baseline.total, 1)
  assert.equal(period.comparison.current.total, 450)
  const other = await invoke(tools, 'query_table', { referenceId: 'second-range', metric: { op: 'sum', columnId: 'C' } })
  assert.equal(other.sample[0].value, 5)
  const secondFile = await invoke(tools, 'query_table', { fileId: second.fileId, metric: { op: 'sum', columnId: 'C' } })
  assert.equal(secondFile.sample[0].value, 1)
  assert.equal(secondFile.sources[0].fileId, second.fileId)
  const narrowSelection = { ...ref, range: 'C2:C2', rowIds: [2], filters: references[0].context.filters }
  const narrowTools = (await createDataTools(store, narrowSelection, new AbortController().signal, () => {})).tools
  const byDate = await invoke(narrowTools, 'query_table', { groupBy: ['A'], metric: { op: 'sum', columnId: 'C' } })
  assert.equal(byDate.sample[0].A, '2026-11-01')
  assert.equal(byDate.sample[0].value, 1)
  const expanded = await invoke(narrowTools, 'compare_periods', { scope: 'workbook', dateColumnId: 'A', valueColumnId: 'C', baseline: { from: '2026-11-01', to: '2026-11-01' }, current: { from: '2026-11-02', to: '2026-11-02' } })
  assert.equal(expanded.comparison.baseline.total, 249 * 250 / 2 - 2)
  assert.equal(expanded.comparison.current.total, 201 * 700 / 2)
  assert.match(expanded.scope, /扩大至授权工作簿/)
  assert.match(expanded.scope, /目标/)
  const unauthorized = await invoke(tools, 'query_table', { fileId: crypto.randomUUID(), metric: { op: 'count' } })
  assert.match(JSON.stringify(unauthorized), /未加入当前对话/)
  await store.saveSheet({ ...ref, revision: first.revision, edits: [{ row: 2, columnId: 'C', value: 1000 }] })
  const stale = await invoke(tools, 'query_table', { referenceId: 'cross-page', metric: { op: 'sum', columnId: 'C' } })
  assert.match(JSON.stringify(stale), /已发生变化/)
})

test('chart selections preserve selected rows separately from broader source lineage', async (t) => {
  const { store } = await setup(t)
  const references = [{ id: 'selected-point', kind: 'chart', chartId: 'chart', title: '日销售', resultId: 'original-result', columns: [{ key: 'date', label: '日期', kind: 'date' }, { key: 'value', label: '金额', kind: 'number' }], rows: [{ date: '2026-11-02', value: 450 }], sources: [] }]
  const events = []
  const { tools, promptContext } = await createDataTools(store, [], new AbortController().signal, (event) => events.push(event), references)
  assert.equal(JSON.parse(promptContext).charts[0].rows.length, 1)
  const selected = await invoke(tools, 'read_chart_reference', { referenceId: 'selected-point' })
  assert.deepEqual(selected.rows, references[0].rows)
  assert.equal(selected.totalRows, 1)
  const chart = await invoke(tools, 'create_chart', { resultId: 'original-result', type: 'bar', title: '选中日期', xKey: 'date', yKey: 'value' })
  assert.ok(chart.chartId)
  assert.deepEqual(events.find((event) => event.type === 'chart_ready').chart.result.rows, references[0].rows)
})


test('running tools accept new table and chart references without losing earlier query results', async (t) => {
  const { store } = await setup(t)
  const file = await imported(store, 'docs/fixtures/shop-sales-test.xlsx')
  const second = await imported(store, 'docs/fixtures/shop-sales-test.xlsx')
  const runtime = await createDataTools(store, [], new AbortController().signal, () => {})
  assert.deepEqual((await invoke(runtime.tools, 'list_workbooks', {})).workbooks, [])
  const ref = { id: 'steered', kind: 'table', revision: file.revision, context: { fileId: file.fileId, sheetId: file.sheets[0].sheetId, range: 'A4:F7', rowIds: [4, 6], filters: [], revision: file.revision } }
  await assert.rejects(runtime.addReferences([{ ...ref, revision: '0'.repeat(64) }], store), /已修改/)
  assert.deepEqual((await invoke(runtime.tools, 'list_workbooks', {})).workbooks, [], 'invalid references must not change the running scope')
  const context = await runtime.addReferences([ref], store)
  assert.match(context, /A4:F7/)
  const listed = await invoke(runtime.tools, 'list_references', {})
  assert.equal(listed.references[0].current, true)
  const result = await invoke(runtime.tools, 'query_table', { referenceId: ref.id, groupBy: ['A'], metric: { op: 'count' } })
  assert.equal(result.matchedRows, 2)
  const chartRef = { id: 'chart-steered', kind: 'chart', chartId: 'original-chart', title: '图表选点', resultId: 'chart-result', columns: [{ key: 'x', label: '日期', kind: 'text' }, { key: 'y', label: '杯数', kind: 'number' }], rows: [{ x: '周一', y: 12 }], sources: [] }
  const next = { ...ref, id: 'other-file', context: { ...ref.context, fileId: second.fileId, sheetId: second.sheets[0].sheetId, revision: second.revision }, revision: second.revision }
  await runtime.addReferences([chartRef, next], store)
  assert.equal((await invoke(runtime.tools, 'list_workbooks', {})).workbooks.length, 2)
  assert.deepEqual((await invoke(runtime.tools, 'read_chart_reference', { referenceId: chartRef.id, offset: 0, limit: 100 })).rows, chartRef.rows)
  assert.equal((await invoke(runtime.tools, 'query_table', { referenceId: next.id, metric: { op: 'count' } })).matchedRows, 2)
  const chart = await invoke(runtime.tools, 'create_chart', { resultId: result.resultId, type: 'bar', title: '中途引用统计', xKey: 'A', yKey: 'value' })
  assert.equal(chart.isError, undefined, JSON.stringify(chart))
})
