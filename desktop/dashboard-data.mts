import type {
  CellValue,
  Column,
  SheetSummary,
  WorkbookStore,
  WorkbookSummary,
} from './data-contract.js'
import type {
  DashboardChange,
  DashboardData,
  DashboardInventoryItem,
  DashboardMaterials,
  DashboardProductSales,
  DashboardRepeat,
  DashboardRepeatItem,
  DashboardSnapshot,
  DashboardWorkbook,
} from './dashboard-contract.js'
import { WorkbookError } from './data/workbook-store.mjs'

const REQUIRED_SHEETS = ['销售明细', '日经营汇总', '库存日报'] as const
const SALES_WINDOW_DAYS = 7
const REPEAT_WINDOW_DAYS = 30
const MATERIAL_LOW_DAYS = 2
const MAX_SHEET_ROWS = 250_000
const PAGE_SIZE = 500
// Fixed salt keeps the explicitly-labelled demonstration values stable across reloads.
const REPEAT_SIMULATION_SEED = 'lantern-repeat-2612'

type Row = Record<string, CellValue>
type SheetRows = { columns: Column[]; rows: Row[] }
type ProductAccumulator = { productId: string; name: string; units7: number; revenue7: number; units30: number; revenue30: number }

class DashboardShapeError extends Error {
  constructor(readonly missing: string[], message: string) {
    super(message)
    this.name = 'DashboardShapeError'
  }
}

function workbookRef(workbook: WorkbookSummary): DashboardWorkbook {
  return {
    fileId: workbook.fileId,
    fileName: workbook.fileName,
    importedAt: workbook.importedAt,
    revision: workbook.revision,
  }
}

function normalizeLabel(label: string) {
  return label.normalize('NFKC').replace(/\s+/g, '')
}

function findColumn(columns: Column[], candidates: string[]) {
  const normalized = columns.map((column) => ({ column, label: normalizeLabel(column.label) }))
  for (const candidate of candidates) {
    const target = normalizeLabel(candidate)
    const exact = normalized.find((entry) => entry.label === target)
    if (exact) return exact.column
  }
  for (const candidate of candidates) {
    const target = normalizeLabel(candidate)
    const partial = normalized.find((entry) => entry.label.includes(target))
    if (partial) return partial.column
  }
  return undefined
}

function requireColumn(columns: Column[], sheetName: string, candidates: string[]) {
  const column = findColumn(columns, candidates)
  if (column) return column
  const label = `${sheetName}.${candidates[0]}`
  throw new DashboardShapeError([label], `工作簿缺少可用的「${label}」列。`)
}

function numberValue(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : null
}

function textValue(value: CellValue): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

function dateValue(value: CellValue): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
  const parsed = new Date(`${text}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : null
}

function shiftDate(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00.000Z`)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, 10)
}

function roundTo(value: number, digits: number) {
  const factor = 10 ** digits
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function changePercent(current: number, previous: number | null) {
  if (previous === null || previous === 0) return null
  return roundTo(((current - previous) / Math.abs(previous)) * 100, 1)
}

function change(current: number, previous: number | null): DashboardChange {
  return { current, previous, changePercent: changePercent(current, previous) }
}

async function readSheetRows(store: WorkbookStore, workbook: WorkbookSummary, sheet: SheetSummary): Promise<SheetRows> {
  if (sheet.rowCount > MAX_SHEET_ROWS) {
    throw new WorkbookError('READ_FAILED', `工作表「${sheet.name}」有 ${sheet.rowCount} 行，超过了仪表盘可汇总的上限。`)
  }
  const first = await store.readSheetPage({
    fileId: workbook.fileId,
    sheetId: sheet.sheetId,
    offset: 0,
    limit: PAGE_SIZE,
  })
  const rows = first.rows.map((row) => row.values)
  for (let offset = first.rows.length; offset < sheet.rowCount; offset += PAGE_SIZE) {
    const page = await store.readSheetPage({
      fileId: workbook.fileId,
      sheetId: sheet.sheetId,
      offset,
      limit: PAGE_SIZE,
    })
    if (!page.rows.length) break
    rows.push(...page.rows.map((row) => row.values))
  }
  return { columns: first.columns, rows }
}

function readSummary(sheet: SheetRows) {
  const date = requireColumn(sheet.columns, '日经营汇总', ['营业日期'])
  const revenue = requireColumn(sheet.columns, '日经营汇总', ['商家实收（元）', '商家实收'])
  const made = requireColumn(sheet.columns, '日经营汇总', ['制作数量'])
  const refunded = requireColumn(sheet.columns, '日经营汇总', ['退款数量'])

  const days = new Map<string, { revenue: number; netUnits: number }>()
  for (const row of sheet.rows) {
    const key = dateValue(row[date.id])
    if (!key) continue
    const day = days.get(key) ?? { revenue: 0, netUnits: 0 }
    day.revenue += numberValue(row[revenue.id]) ?? 0
    day.netUnits += (numberValue(row[made.id]) ?? 0) - (numberValue(row[refunded.id]) ?? 0)
    days.set(key, day)
  }
  if (!days.size) throw new DashboardShapeError(['日经营汇总.营业日期'], '「日经营汇总」里没有可用的营业日期。')
  return days
}

function buildSales(sheet: SheetRows, dataAsOf: string) {
  const date = requireColumn(sheet.columns, '销售明细', ['营业日期'])
  const productId = findColumn(sheet.columns, ['商品ID'])
  const name = requireColumn(sheet.columns, '销售明细', ['品项', '商品名称', '商品'])
  const units = requireColumn(sheet.columns, '销售明细', ['净售出数量'])
  const revenue = requireColumn(sheet.columns, '销售明细', ['商家实收（元）', '商家实收'])

  const start7 = shiftDate(dataAsOf, -(SALES_WINDOW_DAYS - 1))
  const start30 = shiftDate(dataAsOf, -(REPEAT_WINDOW_DAYS - 1))
  const products = new Map<string, ProductAccumulator>()

  for (const row of sheet.rows) {
    const key = dateValue(row[date.id])
    if (!key || key < start30 || key > dataAsOf) continue
    const productName = textValue(row[name.id])
    if (!productName) continue
    const netUnits = numberValue(row[units.id])
    if (netUnits === null) continue
    const id = (productId ? textValue(row[productId.id]) : null) ?? productName
    const mapKey = `${id}\u0000${productName}`
    const product = products.get(mapKey) ?? { productId: id, name: productName, units7: 0, revenue7: 0, units30: 0, revenue30: 0 }
    product.units30 += netUnits
    product.revenue30 += numberValue(row[revenue.id]) ?? 0
    if (key >= start7) {
      product.units7 += netUnits
      product.revenue7 += numberValue(row[revenue.id]) ?? 0
    }
    products.set(mapKey, product)
  }

  const ranked = (items: { productId: string; name: string; units: number; revenue: number }[]): DashboardProductSales[] => items
    .filter((product) => product.units > 0)
    .map((product) => ({
      productId: product.productId,
      name: product.name,
      units: roundTo(product.units, 2),
      revenue: roundTo(product.revenue, 2),
    }))
    .sort((a, b) => b.units - a.units || b.revenue - a.revenue || a.name.localeCompare(b.name, 'zh-CN'))
  const productSales7 = ranked([...products.values()].map((product) => ({
    productId: product.productId,
    name: product.name,
    units: product.units7,
    revenue: product.revenue7,
  })))
  const productSales30 = ranked([...products.values()].map((product) => ({
    productId: product.productId,
    name: product.name,
    units: product.units30,
    revenue: product.revenue30,
  })))
  const repeatUniverse = [...products.values()]
    .filter((product) => product.units30 > 0)
    .map((product) => ({ productId: product.productId, name: product.name, units: product.units30 }))
  return {
    salesWindows: [
      { days: SALES_WINDOW_DAYS, items: productSales7 },
      { days: REPEAT_WINDOW_DAYS, items: productSales30 },
    ],
    repeatUniverse,
  }
}

function hashText(text: string) {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.codePointAt(index) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/**
 * The source workbook has no member ID, so real person-level repeat purchase cannot be computed.
 * These deterministic placeholder values keep the product-level ranking demonstrable without
 * presenting invented numbers as observed customer behaviour.
 */
export function simulateRepeatRanking(products: { productId: string; name: string; units: number }[]): DashboardRepeat {
  const raw = products
    .filter((product) => Number.isFinite(product.units) && product.units > 0)
    .map((product) => {
      const hash = hashText(`${product.productId}|${product.name}|${REPEAT_SIMULATION_SEED}`)
      const firstBuyers = Math.max(20, Math.round(product.units * 0.09 + (hash % 17)))
      const roughRate = 18 + ((hash >>> 8) % 1500) / 100
      const repeatBuyers = Math.round((firstBuyers * roughRate) / 100)
      return {
        productId: product.productId,
        name: product.name,
        repeatBuyers,
        firstBuyers,
        rate: roundTo((repeatBuyers / firstBuyers) * 100, 1),
      }
    })
  raw.sort((a, b) => b.rate - a.rate || b.firstBuyers - a.firstBuyers || a.name.localeCompare(b.name, 'zh-CN'))
  const totalFirst = raw.reduce((sum, item) => sum + item.firstBuyers, 0)
  const totalRepeat = raw.reduce((sum, item) => sum + item.repeatBuyers, 0)
  return {
    simulated: true,
    label: '示意数据',
    definition: '近30天 · 首购会员 · 同商品',
    storeRate: totalFirst > 0 ? roundTo((totalRepeat / totalFirst) * 100, 1) : null,
    items: raw,
  }
}

function isRawMaterial(name: string) {
  return !/(成品|纸杯|杯盖|杯套|吸管|纸袋|包装袋|打包|餐盒|筷子|勺子|标签)/u.test(name)
}

function readMaterials(sheet: SheetRows): DashboardMaterials {
  const date = requireColumn(sheet.columns, '库存日报', ['营业日期'])
  const materialId = findColumn(sheet.columns, ['原料ID'])
  const name = requireColumn(sheet.columns, '库存日报', ['原料名称'])
  const unit = requireColumn(sheet.columns, '库存日报', ['计量单位'])
  const quantity = requireColumn(sheet.columns, '库存日报', ['期末数量'])
  const dailyUsage = requireColumn(sheet.columns, '库存日报', ['近期日均耗用'])
  const daysRemaining = requireColumn(sheet.columns, '库存日报', ['预计可用天数'])

  let asOf: string | null = null
  for (const row of sheet.rows) {
    const key = dateValue(row[date.id])
    if (key && (!asOf || key > asOf)) asOf = key
  }
  if (!asOf) throw new DashboardShapeError(['库存日报.营业日期'], '「库存日报」里没有可用的营业日期。')

  const items: DashboardInventoryItem[] = []
  for (const row of sheet.rows) {
    if (dateValue(row[date.id]) !== asOf) continue
    const materialName = textValue(row[name.id])
    if (!materialName || !isRawMaterial(materialName)) continue
    const amount = numberValue(row[quantity.id])
    if (amount === null) continue
    const usage = numberValue(row[dailyUsage.id])
    const days = numberValue(row[daysRemaining.id]) ?? (usage && usage > 0 ? amount / usage : null)
    items.push({
      materialId: (materialId ? textValue(row[materialId.id]) : null) ?? materialName,
      name: materialName,
      unit: textValue(row[unit.id]) ?? '',
      quantity: roundTo(amount, 4),
      dailyUsage: usage === null ? null : roundTo(usage, 4),
      daysRemaining: days === null ? null : roundTo(days, 2),
      low: days !== null && days < MATERIAL_LOW_DAYS,
    })
  }
  items.sort((a, b) => {
    if (a.daysRemaining === null && b.daysRemaining === null) return a.name.localeCompare(b.name, 'zh-CN')
    if (a.daysRemaining === null) return 1
    if (b.daysRemaining === null) return -1
    return a.daysRemaining - b.daysRemaining || a.name.localeCompare(b.name, 'zh-CN')
  })
  return {
    asOf,
    lowThresholdDays: MATERIAL_LOW_DAYS,
    lowCount: items.filter((item) => item.low).length,
    totalCount: items.length,
    items,
  }
}

async function aggregateWorkbook(store: WorkbookStore, workbook: WorkbookSummary): Promise<DashboardSnapshot> {
  const sheets = new Map(workbook.sheets.map((sheet) => [sheet.name, sheet]))
  const [salesSheet, summarySheet, stockSheet] = await Promise.all([
    readSheetRows(store, workbook, sheets.get('销售明细')!),
    readSheetRows(store, workbook, sheets.get('日经营汇总')!),
    readSheetRows(store, workbook, sheets.get('库存日报')!),
  ])

  const summaryDays = readSummary(summarySheet)
  const dataAsOf = [...summaryDays.keys()].sort().at(-1)!
  const previousWeekday = shiftDate(dataAsOf, -7)
  const currentDay = summaryDays.get(dataAsOf)!
  const previousDay = summaryDays.get(previousWeekday) ?? null
  const recent = Array.from({ length: SALES_WINDOW_DAYS }, (_, index) => {
    const date = shiftDate(dataAsOf, -(SALES_WINDOW_DAYS - 1 - index))
    return { date, value: roundTo(summaryDays.get(date)?.revenue ?? 0, 2) }
  })
  const revenue: DashboardSnapshot['revenue'] = {
    ...change(roundTo(currentDay.revenue, 2), previousDay === null ? null : roundTo(previousDay.revenue, 2)),
    recent,
  }
  const netUnits: DashboardChange = change(
    roundTo(currentDay.netUnits, 2),
    previousDay === null ? null : roundTo(previousDay.netUnits, 2),
  )
  const { salesWindows, repeatUniverse } = buildSales(salesSheet, dataAsOf)
  const materials = readMaterials(stockSheet)

  return {
    state: 'ready',
    workbook: workbookRef(workbook),
    dataAsOf,
    previousWeekday: previousDay === null ? null : previousWeekday,
    revenue,
    netUnits,
    salesWindows,
    repeat: simulateRepeatRanking(repeatUniverse),
    materials,
  }
}

export async function buildDashboard(store: WorkbookStore): Promise<DashboardData> {
  const workbooks = await store.listWorkbooks()
  if (!workbooks.length) {
    return {
      state: 'empty',
      message: '导入一份包含「销售明细」「日经营汇总」「库存日报」的工作簿后，仪表盘会自动汇总。',
    }
  }

  for (const workbook of workbooks) {
    const names = new Set(workbook.sheets.map((sheet) => sheet.name))
    const missing = REQUIRED_SHEETS.filter((name) => !names.has(name))
    if (missing.length) continue
    try {
      return await aggregateWorkbook(store, workbook)
    } catch (error) {
      if (error instanceof DashboardShapeError) {
        return {
          state: 'incompatible',
          workbook: workbookRef(workbook),
          missing: error.missing,
          message: error.message,
        }
      }
      throw error
    }
  }

  const newest = workbooks[0]
  const names = new Set(newest.sheets.map((sheet) => sheet.name))
  const missing = REQUIRED_SHEETS.filter((name) => !names.has(name))
  return {
    state: 'incompatible',
    workbook: workbookRef(newest),
    missing,
    message: `这份工作簿缺少${missing.map((name) => `「${name}」`).join('、')}，暂时无法汇总仪表盘。`,
  }
}
