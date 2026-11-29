import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createDataTools } from '../desktop-dist/data-tools.mjs'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { createArtifactTools } from '../desktop-dist/artifact-tools.mjs'

const call = async (tools, name, input = {}) => {
  const reply = await tools.find((tool) => tool.name === name).handler(input)
  return { isError: reply.isError, ...JSON.parse(reply.content[0].text) }
}
async function setup(t) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-discovery-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const store = createWorkbookStore(profile)
  const preview = await store.pickWorkbook('docs/fixtures/shop-sales-test.xlsx')
  const summary = await store.commitImport({ previewId: preview.previewId, sheets: preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.headerRow })) })
  const ref = { fileId: summary.fileId, sheetId: summary.sheets[0].sheetId }
  return { profile, store, summary, ref }
}

test('stable discovery starts empty and only exposes explicitly associated conversation workbooks', async (t) => {
  const { store, summary } = await setup(t)
  const empty = await createDataTools(store, [], new AbortController().signal, () => {})
  assert.deepEqual((await call(empty.tools, 'list_workbooks')).workbooks, [])
  assert.deepEqual((await call(empty.tools, 'list_references')).references, [])
  const associated = await createDataTools(store, [], new AbortController().signal, () => {}, [], { workbookIds: [summary.fileId], inputPaths: { [summary.fileId]: 'C:/task/inputs/current.xlsx' } })
  const files = await call(associated.tools, 'list_workbooks')
  assert.equal(files.workbooks[0].fileId, summary.fileId)
  assert.equal(files.workbooks[0].inputPath, 'C:/task/inputs/current.xlsx')
  const count = await call(associated.tools, 'query_table', { metric: { op: 'count' } })
  assert.equal(count.matchedRows, 41)
  assert.equal(count.isError, undefined)
})

test('workbook scope merges equal filters, exposes candidates for different filters, and explicit columns return channels', async (t) => {
  const { store, ref, summary } = await setup(t)
  const references = [
    { id: 'head', kind: 'table', context: { ...ref, range: 'A4:F7', filters: [], revision: summary.revision } },
    { id: 'tail', kind: 'table', context: { ...ref, range: 'A44:F44', filters: [], revision: summary.revision } },
  ]
  const { tools } = await createDataTools(store, [], new AbortController().signal, () => {}, references)
  const channels = await call(tools, 'read_range', { referenceId: 'head', range: 'G4:G7' })
  assert.equal(channels.columnCount, 1)
  assert.equal(channels.columns[0].label, '点单渠道')
  assert.equal(channels.rows[0].values.G, '堂食')
  const extra = await call(tools, 'read_range', { referenceId: 'head', includeColumns: ['G'] })
  assert.equal(extra.columnCount, 7)
  assert.equal(extra.rows[1].values.G, '外卖')
  const outside = await call(tools, 'read_range', { referenceId: 'head', range: 'A40:G44' })
  assert.equal(outside.code, 'OUTSIDE_SELECTION')
  const expanded = await call(tools, 'read_range', { fileId: summary.fileId, scope: 'workbook', range: 'A40:G44' })
  assert.equal(expanded.isError, undefined)
  assert.equal(expanded.rowCount, 5)
  const changed = [references[0], { ...references[1], context: { ...references[1].context, filters: [{ columnId: 'G', op: 'eq', value: '外卖' }] } }]
  const different = await createDataTools(store, [], new AbortController().signal, () => {}, changed)
  const ambiguous = await call(different.tools, 'read_range', { scope: 'workbook', range: 'A40:G44' })
  assert.equal(ambiguous.code, 'AMBIGUOUS_REFERENCE')
  assert.deepEqual(ambiguous.details.candidates.map((entry) => entry.referenceId), ['head', 'tail'])
})

test('historical references remain discoverable without becoming the next turn default selection', async (t) => {
  const { store, ref, summary } = await setup(t)
  const history = [{ id: 'previous', kind: 'table', context: { ...ref, range: 'A4:F7', filters: [] } }]
  const { tools } = await createDataTools(store, [], new AbortController().signal, () => {}, [], { workbookIds: [summary.fileId], availableReferences: history })
  const list = await call(tools, 'list_references')
  assert.equal(list.references[0].current, false)
  const all = await call(tools, 'query_table', { metric: { op: 'count' } })
  assert.equal(all.matchedRows, 41)
  const previous = await call(tools, 'query_table', { referenceId: 'previous', metric: { op: 'count' } })
  assert.equal(previous.matchedRows, 4)
})

test('data registry preserves real query results for chart creation in a later tool instance', async (t) => {
  const { store, ref } = await setup(t)
  const saved = new Map()
  const charts = []
  const registry = { saveResult: async (result) => saved.set(result.resultId, structuredClone(result)), getResult: async (id) => saved.get(id), saveChart: async (chart) => charts.push(chart) }
  const first = await createDataTools(store, ref, new AbortController().signal, () => {}, [], { registry })
  const query = await call(first.tools, 'query_table', { groupBy: ['B'], metric: { op: 'sum', columnId: 'D' } })
  const next = await createDataTools(store, [], new AbortController().signal, () => {}, [], { registry })
  const chart = await call(next.tools, 'create_chart', { resultId: query.resultId, type: 'bar', title: '杯数', xKey: 'B', yKey: 'value' })
  assert.ok(chart.chartId)
  assert.equal(charts[0].result.resultId, query.resultId)
})

test('real artifact registry keeps an empty grouped query valid and declines to publish an empty chart', async (t) => {
  const { profile, store, ref } = await setup(t)
  const events = []
  const published = createArtifactTools({ store: createArtifactStore(profile), scope: { workspaceId: 'default', conversationId: crypto.randomUUID(), runId: crypto.randomUUID() }, cwd: profile, allowedRoots: [profile], emit: (event) => events.push(event) })
  const first = await createDataTools(store, ref, new AbortController().signal, () => {}, [], { registry: published.registry })
  const result = await call(first.tools, 'query_table', { groupBy: ['B'], filters: [{ columnId: 'B', op: 'eq', value: '不存在的品项' }], metric: { op: 'sum', columnId: 'D' } })
  assert.equal(result.isError, undefined)
  assert.equal(result.matchedRows, 0)
  assert.deepEqual((await published.registry.getResult(result.resultId)).rows, [])
  const chart = await call(first.tools, 'create_chart', { resultId: result.resultId, type: 'bar', title: '空查询', xKey: 'B', yKey: 'value' })
  assert.equal(chart.isError, true)
  assert.equal(events.some((event) => event.type === 'artifact_ready'), false)
})
