import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createDataTools } from '../desktop-dist/data-tools.mjs'
import { queryTable } from '../desktop-dist/data-analysis.mjs'

async function imported(t, filename = 'docs/fixtures/shop-sales-test.xlsx') {
  const profile = await mkdtemp(join(tmpdir(), 'sheet-test-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const store = createWorkbookStore(profile)
  const preview = await store.pickWorkbook(filename)
  const summary = await store.commitImport({ previewId: preview.previewId, sheets: preview.sheets.map((s) => ({ sheetId: s.sheetId, headerRow: s.suggestedHeaderRow ?? s.headerRow })) })
  return { store, summary, profile, ref: { fileId: summary.fileId, sheetId: summary.sheets[0].sheetId } }
}

test('11/13 includes three records; filters apply before pagination and match chart sums', async (t) => {
  const { store, ref } = await imported(t)
  const filters = [{ columnId: 'A', op: 'eq', value: '2026-11-13' }]
  const page = await store.readSheetPage({ ...ref, filters, offset: 0, limit: 1, includeSummary: true })
  assert.equal(page.matchedRows, 3)
  assert.equal(page.rows.length, 1)
  assert.equal(page.totals.F, 1370)
  const second = await store.readSheetPage({ ...ref, filters, offset: 2, limit: 1 })
  assert.equal(second.rows[0].excelRow, 32)
  const latte = [...filters, { columnId: 'B', op: 'eq', value: '冰拿铁' }]
  assert.equal((await store.readSheetPage({ ...ref, filters: latte, offset: 0, limit: 40 })).totals.F, 1050)
  const result = await queryTable(store, ref, { filters: latte, groupBy: ['A'], metric: { op: 'sum', columnId: 'F' } }, new AbortController().signal)
  assert.equal(result.result.rows[0].value, 1050)
  assert.match(result.result.scope, /冰拿铁/)
  assert.equal(result.result.revisions[ref.fileId], page.revision)
})

test('save persists on restart, keeps original bytes and rejects stale revisions and header edits', async (t) => {
  const { store, ref, profile } = await imported(t)
  const original = await readFile('docs/fixtures/shop-sales-test.xlsx')
  const page = await store.readSheetPage({ ...ref, offset: 0, limit: 40 })
  const updated = await store.saveSheet({ ...ref, revision: page.revision, edits: [{ row: 4, columnId: 'F', value: 700 }] })
  assert.notEqual(updated.revision, page.revision)
  const reopened = createWorkbookStore(profile)
  const saved = await reopened.readSheetPage({ ...ref, offset: 0, limit: 40 })
  assert.equal(saved.rows[0].values.F, 700)
  assert.equal((await reopened.listWorkbooks())[0].revision, updated.revision)
  assert.deepEqual(await readFile(join(profile, 'workbooks', ref.fileId, 'original.xlsx')), original)
  assert.deepEqual(await readFile('docs/fixtures/shop-sales-test.xlsx'), original)
  await assert.rejects(store.saveSheet({ ...ref, revision: page.revision, edits: [{ row: 4, columnId: 'F', value: 0 }] }), /发生变化/)
  await assert.rejects(store.saveSheet({ ...ref, revision: saved.revision, edits: [{ row: 3, columnId: 'F', value: 0 }] }), /已有数据行/)
  await reopened.saveSheet({ ...ref, revision: saved.revision, edits: [{ row: 4, columnId: 'F', value: null }] })
  assert.equal((await reopened.readSheetPage({ ...ref, offset: 0, limit: 40 })).rows[0].values.F, null)
  assert.deepEqual(await readFile(join(profile, 'workbooks', ref.fileId, 'original.xlsx')), original)
})

test('formula workbooks reject edits without changing disk bytes', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'sheet-formulas-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, 'formula.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('销售')
  sheet.addRow(['数量', '金额'])
  sheet.addRow([2, { formula: 'A2*10', result: 20 }])
  await workbook.xlsx.writeFile(file)
  const { store, ref, profile } = await imported(t, file)
  const page = await store.readSheetPage({ ...ref, offset: 0, limit: 40 })
  await assert.rejects(store.saveSheet({ ...ref, revision: page.revision, edits: [{ row: 2, columnId: 'A', value: 3 }] }), /含有公式/)
  assert.deepEqual(await readFile(join(profile, 'workbooks', ref.fileId, 'workbook.xlsx')), await readFile(file))
})

test('assistant inherits filters, including when reading a range that omits the filter column', async (t) => {
  const { store, ref } = await imported(t)
  const filters = [{ columnId: 'B', op: 'eq', value: '冰拿铁' }]
  const { tools } = await createDataTools(store, { ...ref, range: 'A4:G44', filters }, new AbortController().signal, () => {})
  const query = await tools.find((tool) => tool.name === 'query_table').handler({ groupBy: ['A'], metric: { op: 'sum', columnId: 'F' } })
  assert.equal(query.isError, undefined)
  const data = JSON.parse(query.content[0].text)
  assert.equal(data.sample[0].value, 1050)
  assert.match(data.scope, /冰拿铁/)
  const read = await tools.find((tool) => tool.name === 'read_range').handler({ range: 'F4:F44' })
  const rows = JSON.parse(read.content[0].text)
  assert.equal(rows.rowCount, 28)
  assert.equal(rows.rows.some((row) => row.excelRow === 32), false)
})

test('filtering across 200-row scan chunks preserves Excel row numbers and empty results', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'sheet-pages-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, 'pages.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('销售')
  sheet.addRow(['品项', '金额'])
  for (let i = 1; i <= 450; i++) sheet.addRow([i === 450 ? '目标' : '其他', i])
  await workbook.xlsx.writeFile(file)
  const { store, ref } = await imported(t, file)
  const filtered = await store.readSheetPage({ ...ref, offset: 0, limit: 40, filters: [{ columnId: 'A', op: 'eq', value: '目标' }] })
  assert.equal(filtered.matchedRows, 1)
  assert.equal(filtered.rows[0].excelRow, 451)
  assert.equal(filtered.totals.B, 450)
  const empty = await store.readSheetPage({ ...ref, offset: 0, limit: 40, filters: [{ columnId: 'A', op: 'eq', value: '不存在' }] })
  assert.equal(empty.matchedRows, 0)
  assert.deepEqual(empty.rows, [])
  assert.equal(empty.totals.B, 0)
})

test('multi-select uses OR within one column and AND across columns, shared with assistant tools', async (t) => {
  const { store, ref } = await imported(t)
  const filters = [
    { columnId: 'B', op: 'in', value: ['冰拿铁', '美式咖啡'] },
    { columnId: 'G', op: 'in', value: ['外卖'] },
  ]
  const page = await store.readSheetPage({ ...ref, filters, offset: 0, limit: 40 })
  assert.equal(page.matchedRows, 14)
  assert.deepEqual(page.rows.map((row) => row.excelRow), Array.from({ length: 14 }, (_, index) => 5 + index * 2))
  const { tools } = await createDataTools(store, { ...ref, filters, rowCount: 14 }, new AbortController().signal, () => {})
  const query = await tools.find((tool) => tool.name === 'query_table').handler({ metric: { op: 'sum', columnId: 'F' } })
  const result = JSON.parse(query.content[0].text)
  assert.equal(result.sample[0].value, page.totals.F)
  assert.match(result.scope, /冰拿铁、美式咖啡/)
  const empty = await store.readSheetPage({ ...ref, filters: [{ columnId: 'B', op: 'in', value: [] }], offset: 0, limit: 40 })
  assert.equal(empty.matchedRows, 0)
  const cleared = await store.readSheetPage({ ...ref, filters: [], offset: 0, limit: 40, includeSummary: true })
  assert.equal(cleared.matchedRows, 41)
})
