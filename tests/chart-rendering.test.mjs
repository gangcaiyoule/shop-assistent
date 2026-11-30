import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

async function frontendModule(path) {
  const source = await readFile(resolve(path), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from ['"]\.\.\/\.\.\/\.\.\/\.\.\/desktop\/([^'"]+)['"]/g, (_, name) => `from ${JSON.stringify(pathToFileURL(resolve('desktop-dist', name + '.js')).href)}`)
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
}
const { buildChartModel, chartPanelModels } = await frontendModule('frontend/src/desktop/charts/chart-model.ts')
const { chartReference, chartReferenceTsv } = await frontendModule('frontend/src/desktop/charts/chart-selection.ts')
const payload = (spec = {}, rows) => ({ chartId: 'chart', spec: { resultId: 'result', type: 'line', title: '经营变化', xKey: 'day', yKey: 'sales', ...spec }, result: {
  resultId: 'result', columns: [{ key: 'day', label: '日期', kind: 'date' }, { key: 'sales', label: '销售额', kind: 'number', unit: '元' }, { key: 'orders', label: '订单数', kind: 'number', unit: '单' }, { key: 'channel', label: '渠道', kind: 'text' }],
  rows: rows ?? [{ day: '2026-11-29', sales: 240, orders: 12 }, { day: '2026-11-30', sales: 160, orders: 8 }], sources: [],
} })
test('legacy single metric payload still produces the original categories, values and units', () => {
  const model = buildChartModel(payload())
  assert.equal(typeof model, 'object')
  assert.deepEqual(model.categories, ['2026-11-29', '2026-11-30'])
  assert.deepEqual(model.series[0].values, [240, 160])
  assert.equal(model.series[0].unit, '元'); assert.equal(model.orientation, 'vertical')
})
test('combo metrics preserve per-series units and axes; clicking one metric only references its real fields', () => {
  const chart = payload({ type: 'combo', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', axis: 'right', type: 'line' }] })
  const model = buildChartModel(chart)
  assert.deepEqual(model.series.map(({ type, axis, unit }) => ({ type, axis, unit })), [{ type: 'bar', axis: 'left', unit: '元' }, { type: 'line', axis: 'right', unit: '单' }])
  const ref = chartReference(chart, model, { from: 0, to: 1, seriesIndex: 1 })
  assert.deepEqual(ref.columns.map((column) => column.key), ['day', 'orders'])
  assert.deepEqual(ref.rows, [{ day: '2026-11-29', orders: 12 }, { day: '2026-11-30', orders: 8 }])
})
test('horizontal stacked groups remain separate and a selected channel does not include another channel', () => {
  const chart = payload({ type: 'bar', seriesKey: 'channel', orientation: 'horizontal', series: [{ yKey: 'sales', stack: 'sales' }] }, [
    { day: '2026-11-29', sales: 120, channel: '堂食' }, { day: '2026-11-29', sales: 80, channel: '外卖' },
  ])
  const model = buildChartModel(chart)
  assert.equal(model.orientation, 'horizontal')
  assert.deepEqual(model.series.map((entry) => entry.stack), ['sales', 'sales'])
  const ref = chartReference(chart, model, { from: 0, to: 0, seriesIndex: 1 })
  assert.deepEqual(ref.rows, [{ day: '2026-11-29', sales: 80, channel: '外卖' }])
})
test('separate panels retain global series identity and selection references only the selected panel metrics', () => {
  const chart = payload({ type: 'combo', series: [{ yKey: 'sales', type: 'bar', panelId: 'money' }, { yKey: 'orders', type: 'line', panelId: 'volume' }], panels: [{ id: 'money', title: '金额' }, { id: 'volume', title: '数量' }] })
  const model = buildChartModel(chart), panels = chartPanelModels(model)
  assert.equal(panels.length, 2)
  assert.equal(panels[1].series[0].index, 1)
  assert.equal(panels[1].title, '数量')
  const ref = chartReference(chart, model, { from: 1, to: 1, panelId: 'volume' })
  assert.deepEqual(ref.columns.map((column) => column.key), ['day', 'orders'])
  assert.deepEqual(ref.rows, [{ day: '2026-11-30', orders: 8 }])
})
test('ambiguous duplicate points and mixed-unit axes are rejected instead of silently aggregated', () => {
  assert.match(buildChartModel(payload({}, [{ day: '2026-11-29', sales: 2 }, { day: '2026-11-29', sales: 3 }])), /多条记录/)
  assert.match(buildChartModel(payload({ type: 'combo', series: [{ yKey: 'sales' }, { yKey: 'orders' }] })), /单位/)
})

test('hidden metrics never enter keyboard/range references, and real zero and null values survive', () => {
  const chart = payload({ type: 'combo', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', type: 'line', axis: 'right' }] }, [
    { day: '2026-11-29', sales: 0, orders: 12 }, { day: '2026-11-30', sales: null, orders: 8 },
  ])
  const model = buildChartModel(chart)
  const ref = chartReference(chart, model, { from: 0, to: 1 }, { 1: false })
  assert.deepEqual(ref.columns.map((column) => column.key), ['day', 'sales'])
  assert.deepEqual(ref.rows, [{ day: '2026-11-29', sales: 0 }, { day: '2026-11-30', sales: null }])
  assert.equal(chartReference(chart, model, { from: 0, to: 0, seriesIndex: 1 }, { 1: false }), null)
  assert.equal(chartReference(chart, model, { from: 0, to: 1 }, { 0: false, 1: false }), null)
})

test('filtering grouped multi-metric series excludes hidden values independently for each group', () => {
  const chart = payload({ type: 'combo', seriesKey: 'channel', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', type: 'line', axis: 'right' }] }, [
    { day: '2026-11-29', sales: 120, orders: 12, channel: '堂食' },
    { day: '2026-11-29', sales: 80, orders: 8, channel: '外卖' },
  ])
  const model = buildChartModel(chart)
  const ref = chartReference(chart, model, { from: 0, to: 0 }, { 0: false, 3: false })
  assert.deepEqual(ref.rows, [{ day: '2026-11-29', orders: 12, channel: '堂食' }, { day: '2026-11-29', sales: 80, channel: '外卖' }])
  assert.match(ref.label, /销售额 · 外卖/)
  assert.match(ref.label, /订单数 · 堂食/)
})

test('copying a selected range includes only visible metrics with units and preserves zero and blank cells', () => {
  const chart = payload({ type: 'combo', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', type: 'line', axis: 'right' }] }, [
    { day: '2026-11-29', sales: 0, orders: 12 }, { day: '2026-11-30', sales: null, orders: 8 },
  ])
  const reference = chartReference(chart, buildChartModel(chart), { from: 0, to: 1 }, { 1: false })
  assert.equal(chartReferenceTsv(reference), '日期\t销售额（元）\n2026-11-29\t0\n2026-11-30\t')
})

test('copying does not append a second unit to a source column that already includes it', () => {
  const chart = payload()
  chart.result.columns.find((column) => column.key === 'sales').label = '销售额（元）'
  const reference = chartReference(chart, buildChartModel(chart), { from: 0, to: 0 })
  assert.equal(chartReferenceTsv(reference), '日期\t销售额（元）\n2026-11-29\t240')
})

test('copying grouped labels keeps pasted cells rectangular when source text contains tabs or newlines', () => {
  const chart = payload({ seriesKey: 'channel' }, [{ day: '2026-11-29', sales: 10, channel: '堂食\t会员\n折扣' }])
  const reference = chartReference(chart, buildChartModel(chart), { from: 0, to: 0 })
  assert.equal(chartReferenceTsv(reference), '日期\t销售额（元）\t渠道\n2026-11-29\t10\t堂食 会员 折扣')
})

test('panel-local models resolve global series IDs rather than treating them as array offsets', () => {
  const chart = payload({ type: 'combo', series: [{ yKey: 'sales', type: 'bar', panelId: 'money' }, { yKey: 'orders', type: 'line', panelId: 'volume' }], panels: [{ id: 'money', title: '金额' }, { id: 'volume', title: '数量' }] })
  const panel = chartPanelModels(buildChartModel(chart))[1]
  const ref = chartReference(chart, panel, { from: 1, to: 1, seriesIndex: 1, panelId: 'volume' })
  assert.deepEqual(ref.rows, [{ day: '2026-11-30', orders: 8 }])
})
