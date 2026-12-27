import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { buildDashboard, simulateRepeatRanking } from '../desktop-dist/dashboard-data.mjs'

async function tempProfile(t) {
  const profile = await mkdtemp(join(tmpdir(), 'dashboard-test-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  return profile
}

async function writeWorkbook(profile, name, sheets) {
  const file = join(profile, name)
  const workbook = new ExcelJS.Workbook()
  for (const [sheetName, rows] of sheets) {
    const sheet = workbook.addWorksheet(sheetName)
    for (const row of rows) sheet.addRow(row)
  }
  await workbook.xlsx.writeFile(file)
  return file
}

async function importWorkbook(store, file) {
  const preview = await store.pickWorkbook(file)
  return store.commitImport({
    previewId: preview.previewId,
    sheets: preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.suggestedHeaderRow ?? sheet.headerRow })),
  })
}

const fullSheets = [
  ['销售明细', [
    ['营业日期', '商品ID', '品项', '净售出数量', '商家实收（元）'],
    ['2026-01-08', 'P1', '美式', 5, 100],
    ['2026-01-08', 'P2', '拿铁', 3, 90],
    ['2026-01-07', 'P1', '美式', 2, 40],
    ['2026-01-07', 'P2', '拿铁', 4, 120],
    ['2026-01-02', 'P3', '手冲', 6, 180],
    ['2026-01-01', 'P3', '手冲', 10, 300],
    ['2025-12-09', 'P4', '过期商品', 99, 1000],
  ]],
  ['日经营汇总', [
    ['营业日期', '商家实收（元）', '制作数量', '退款数量'],
    ['2026-01-01', 1000, 20, 0],
    ['2026-01-02', 900, 18, 0],
    ['2026-01-03', 1100, 22, 0],
    ['2026-01-04', 1200, 24, 0],
    ['2026-01-05', 950, 19, 0],
    ['2026-01-06', 1050, 21, 0],
    ['2026-01-07', 980, 20, 0],
    ['2026-01-08', 800, 15, 2],
  ]],
  ['库存日报', [
    ['营业日期', '原料ID', '原料名称', '计量单位', '期末数量', '近期日均耗用', '预计可用天数'],
    ['2026-01-07', 'M1', '鲜牛奶', 'L', 99, 2, 49.5],
    ['2026-01-08', 'M1', '鲜牛奶', 'L', 2, 2, 1],
    ['2026-01-08', 'M2', '咖啡豆', 'kg', 10, 1, 10],
    ['2026-01-08', 'X1', '纸杯', '个', 100, 10, 10],
    ['2026-01-08', 'X2', '黄油可颂成品', '件', 5, 10, 0.5],
  ]],
]

test('empty store teaches how to populate the dashboard', async (t) => {
  const store = createWorkbookStore(await tempProfile(t))
  const data = await buildDashboard(store)
  assert.equal(data.state, 'empty')
  assert.match(data.message, /销售明细/)
  assert.match(data.message, /库存日报/)
})

test('builds the approved dashboard metrics from real workbook sheets', async (t) => {
  const profile = await tempProfile(t)
  const store = createWorkbookStore(profile)
  await importWorkbook(store, await writeWorkbook(profile, '经营数据.xlsx', fullSheets))
  const data = await buildDashboard(store)

  assert.equal(data.state, 'ready')
  assert.equal(data.workbook.fileName, '经营数据.xlsx')
  assert.equal(data.dataAsOf, '2026-01-08')
  assert.equal(data.previousWeekday, '2026-01-01')
  assert.deepEqual(data.revenue, {
    current: 800,
    previous: 1000,
    changePercent: -20,
    recent: [
      { date: '2026-01-02', value: 900 },
      { date: '2026-01-03', value: 1100 },
      { date: '2026-01-04', value: 1200 },
      { date: '2026-01-05', value: 950 },
      { date: '2026-01-06', value: 1050 },
      { date: '2026-01-07', value: 980 },
      { date: '2026-01-08', value: 800 },
    ],
  })
  assert.deepEqual(data.netUnits, { current: 13, previous: 20, changePercent: -35 })
  assert.deepEqual(data.salesWindows.map((window) => window.days), [7, 30])
  assert.deepEqual(data.salesWindows.find((window) => window.days === 7).items, [
    { productId: 'P2', name: '拿铁', units: 7, revenue: 210 },
    { productId: 'P1', name: '美式', units: 7, revenue: 140 },
    { productId: 'P3', name: '手冲', units: 6, revenue: 180 },
  ])
  assert.deepEqual(data.salesWindows.find((window) => window.days === 30).items, [
    { productId: 'P3', name: '手冲', units: 16, revenue: 480 },
    { productId: 'P2', name: '拿铁', units: 7, revenue: 210 },
    { productId: 'P1', name: '美式', units: 7, revenue: 140 },
  ])

  assert.equal(data.repeat.simulated, true)
  assert.equal(data.repeat.label, '示意数据')
  assert.match(data.repeat.definition, /同商品/)
  assert.deepEqual(data.repeat.items.map((item) => item.productId).sort(), ['P1', 'P2', 'P3'])
  assert.ok(data.repeat.items.every((item) => item.firstBuyers >= 20))
  assert.ok(data.repeat.items.every((item) => item.rate === Math.round((item.repeatBuyers / item.firstBuyers) * 1000) / 10))
  assert.ok(data.repeat.items.every((item, index, items) => index === 0 || items[index - 1].rate >= item.rate))
  assert.equal(data.repeat.storeRate, Math.round((data.repeat.items.reduce((sum, item) => sum + item.repeatBuyers, 0) / data.repeat.items.reduce((sum, item) => sum + item.firstBuyers, 0)) * 1000) / 10)

  assert.equal(data.materials.asOf, '2026-01-08')
  assert.equal(data.materials.lowThresholdDays, 2)
  assert.equal(data.materials.totalCount, 2)
  assert.equal(data.materials.lowCount, 1)
  assert.deepEqual(data.materials.items.map(({ materialId, name, unit, quantity, daysRemaining, low }) => ({ materialId, name, unit, quantity, daysRemaining, low })), [
    { materialId: 'M1', name: '鲜牛奶', unit: 'L', quantity: 2, daysRemaining: 1, low: true },
    { materialId: 'M2', name: '咖啡豆', unit: 'kg', quantity: 10, daysRemaining: 10, low: false },
  ])
})

test('reports an incompatible workbook instead of inventing revenue or stock', async (t) => {
  const profile = await tempProfile(t)
  const store = createWorkbookStore(profile)
  await importWorkbook(store, await writeWorkbook(profile, '简单销售表.xlsx', [
    ['销售明细', [['营业日期', '品项', '净售出数量'], ['2026-01-08', '美式', 3]]],
  ]))
  const data = await buildDashboard(store)
  assert.equal(data.state, 'incompatible')
  assert.deepEqual(data.missing, ['日经营汇总', '库存日报'])
  assert.match(data.message, /日经营汇总/)
  assert.match(data.message, /库存日报/)
})

test('simulated product repurchase ranking is stable across reloads', () => {
  const products = [
    { productId: 'P1', name: '美式', units: 320 },
    { productId: 'P2', name: '拿铁', units: 540 },
    { productId: 'P3', name: '手冲', units: 90 },
  ]
  const first = simulateRepeatRanking(products)
  const second = simulateRepeatRanking([...products].reverse())
  assert.deepEqual(first, second)
  assert.equal(first.simulated, true)
  assert.equal(first.items.length, 3)
  assert.ok(first.items.every((item) => item.rate >= 0 && item.rate <= 100))
  assert.ok(first.storeRate !== null && first.storeRate > 0 && first.storeRate <= 100)
  assert.deepEqual(simulateRepeatRanking([]).items, [])
  assert.equal(simulateRepeatRanking([]).storeRate, null)
})
