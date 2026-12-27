import type { CellValue, Column, SheetPage, WorkbookStore, WorkbookSummary } from './data-contract.js'
import type { InventoryCheckResult } from './task-contract.js'

const LOW_DAYS = 2
const PAGE_SIZE = 500

type Row = Record<string, CellValue>
type Material = { id: string; name: string; unit: string; quantity: number; dailyUsage: number | null; days: number }

function normalize(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '')
}

function findColumn(columns: Column[], labels: string[]) {
  const normalized = columns.map((column) => ({ column, label: normalize(column.label) }))
  for (const label of labels) {
    const target = normalize(label)
    const exact = normalized.find((entry) => entry.label === target)
    if (exact) return exact.column
  }
  for (const label of labels) {
    const target = normalize(label)
    const partial = normalized.find((entry) => entry.label.includes(target))
    if (partial) return partial.column
  }
  return undefined
}

function requiredColumn(columns: Column[], labels: string[], name: string) {
  const column = findColumn(columns, labels)
  if (!column) throw new Error(`库存日报缺少「${name}」列。`)
  return column
}

function numberValue(value: CellValue) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : null
}

function textValue(value: CellValue) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

function dateValue(value: CellValue) {
  if (typeof value !== 'string') return null
  const text = value.trim().slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null
}

function isRawMaterial(name: string) {
  return !/(成品|纸杯|杯盖|杯套|吸管|纸袋|包装袋|打包|餐盒|筷子|勺子|标签)/u.test(name)
}

async function readAllRows(store: WorkbookStore, workbook: WorkbookSummary, sheet: WorkbookSummary['sheets'][number]) {
  const first = await store.readSheetPage({ fileId: workbook.fileId, sheetId: sheet.sheetId, offset: 0, limit: PAGE_SIZE })
  const rows: Row[] = first.rows.map((row) => row.values)
  for (let offset = first.rows.length; offset < sheet.rowCount; offset += PAGE_SIZE) {
    const page: SheetPage = await store.readSheetPage({ fileId: workbook.fileId, sheetId: sheet.sheetId, offset, limit: PAGE_SIZE })
    if (!page.rows.length) break
    rows.push(...page.rows.map((row) => row.values))
  }
  return { columns: first.columns, rows }
}

export type InventoryAlertResult = { shouldNotify: boolean; output: string; count: number; checkResult: InventoryCheckResult }

const unavailable = (reason: InventoryCheckResult['reason']): InventoryCheckResult => ({ state: 'unavailable', count: 0, thresholdDays: LOW_DAYS, reason })

export async function checkInventoryShortage(store: WorkbookStore): Promise<InventoryAlertResult> {
  const workbooks = await store.listWorkbooks()
  const workbook = workbooks.find((item) => item.sheets.some((sheet) => sheet.name === '库存日报'))
  if (!workbook) return { shouldNotify: false, count: 0, output: '库存告警检查完成，当前没有包含「库存日报」的工作簿。', checkResult: unavailable('missing_workbook') }
  const sheet = workbook.sheets.find((item) => item.name === '库存日报')!
  const data = await readAllRows(store, workbook, sheet)
  const date = requiredColumn(data.columns, ['营业日期'], '营业日期')
  const materialId = findColumn(data.columns, ['原料ID'])
  const name = requiredColumn(data.columns, ['原料名称'], '原料名称')
  const unit = requiredColumn(data.columns, ['计量单位'], '计量单位')
  const quantity = requiredColumn(data.columns, ['期末数量'], '期末数量')
  const usage = requiredColumn(data.columns, ['近期日均耗用'], '近期日均耗用')
  const daysColumn = findColumn(data.columns, ['预计可用天数'])

  const asOf = data.rows.map((row) => dateValue(row[date.id])).filter((value): value is string => !!value).sort().at(-1)
  if (!asOf) return { shouldNotify: false, count: 0, output: '库存告警检查完成，库存日报没有可用营业日期。', checkResult: unavailable('missing_date') }

  const materials: Material[] = []
  for (const row of data.rows) {
    if (dateValue(row[date.id]) !== asOf) continue
    const materialName = textValue(row[name.id])
    const amount = numberValue(row[quantity.id])
    if (!materialName || amount === null || !isRawMaterial(materialName)) continue
    const dailyUsage = numberValue(row[usage.id])
    const days = daysColumn ? numberValue(row[daysColumn.id]) : dailyUsage && dailyUsage > 0 ? amount / dailyUsage : null
    if (days === null || days >= LOW_DAYS) continue
    materials.push({ id: textValue(materialId?.id ? row[materialId.id] : null) ?? materialName, name: materialName, unit: textValue(row[unit.id]) ?? '', quantity: amount, dailyUsage, days })
  }
  materials.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name, 'zh-CN'))
  if (!materials.length) return { shouldNotify: false, count: 0, output: `库存告警检查完成\n\n数据日期：${asOf}\n规则：预计可用天数 < ${LOW_DAYS} 天\n结果：未发现原料缺货。`, checkResult: { state: 'clear', checkedDate: asOf, count: 0, thresholdDays: LOW_DAYS } }

  const lines = materials.map((item) => `- **${item.name}**　${item.quantity} ${item.unit}　预计可用 **${item.days.toFixed(2)} 天**`)
  return {
    shouldNotify: true,
    count: materials.length,
    output: [`## 原料库存告警`, `预计可用天数小于 ${LOW_DAYS} 天的原料共 **${materials.length} 项**。`, '', ...lines, '', `数据日期：${asOf}`, `检查规则：预计可用天数 < ${LOW_DAYS} 天`].join('\n'),
    checkResult: { state: 'shortage', checkedDate: asOf, count: materials.length, thresholdDays: LOW_DAYS },
  }
}
