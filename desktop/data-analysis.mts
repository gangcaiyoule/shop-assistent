import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  CellValue, ChartComparison, Column, DataRow, Period, QueryResult, RangeRef,
  SheetPage, SheetRef, WorkbookStore,
} from './data-contract.js'

const dayMs = 86_400_000
const pageSize = 200
const maxScanRows = 50_000
const columnId = z.string().regex(/^[A-Z]{1,3}$/).describe('工作簿中的列字母，例如 A、D 或 AA')
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('日期 YYYY-MM-DD')
const filter = z.object({
  columnId,
  op: z.enum(['eq', 'neq', 'gte', 'lte', 'contains']),
  value: z.union([z.string().max(250), z.number(), z.boolean(), z.null()]),
})
const filters = z.array(filter).max(12).optional()
const dateWindow = z.object({ from: isoDate, to: isoDate })
const range = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/)

export const queryTableSchema = z.object({
  sheetId: z.string().max(128).optional(),
  range: range.optional().describe('可选的 A1 数据范围，如 A4:G31'),
  filters,
  groupBy: z.array(columnId).max(3).optional(),
  metric: z.discriminatedUnion('op', [
    z.object({ op: z.literal('count') }),
    z.object({ op: z.literal('sum'), columnId }),
  ]),
  sort: z.enum(['group_asc', 'value_desc']).optional(),
  limit: z.number().int().min(1).max(366).optional(),
})

export const comparePeriodsSchema = z.object({
  sheetId: z.string().max(128).optional(),
  dateColumnId: columnId,
  valueColumnId: columnId,
  baseline: dateWindow,
  current: dateWindow,
  filters,
  groupBy: columnId.optional(),
})

type Filter = z.infer<typeof filter>
type Metric = z.infer<typeof queryTableSchema>['metric']
type DateWindow = z.infer<typeof dateWindow>

function columnKey(id: string) {
  return [...id].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0)
}

function getColumn(columns: Column[], id: string) {
  const column = columns.find((entry) => entry.id === id)
  if (!column) throw new Error(`该数据范围没有 ${id} 列。`)
  return column
}

function valueAt(row: DataRow, id: string) {
  return row.values[id] ?? null
}

function matches(row: DataRow, filters: Filter[]) {
  return filters.every(({ columnId, op, value }) => {
    const actual = valueAt(row, columnId)
    if (op === 'eq') return actual === value
    if (op === 'neq') return actual !== value
    if (op === 'contains') return typeof actual === 'string' && typeof value === 'string' && actual.includes(value)
    if (typeof actual === 'number' && typeof value === 'number' || typeof actual === 'string' && typeof value === 'string') {
      return op === 'gte' ? actual >= value : actual <= value
    }
    return false
  })
}

function sourcesFor(sheet: SheetRef, columns: Column[], rows: DataRow[]): RangeRef[] {
  const first = columns[0]?.id
  const last = columns.at(-1)?.id
  if (!first || !last || rows.length === 0) return []
  const bounds: { first: number; last: number }[] = []
  for (const { excelRow } of rows) {
    const current = bounds.at(-1)
    if (current && current.last + 1 === excelRow) current.last = excelRow
    else bounds.push({ first: excelRow, last: excelRow })
  }
  if (bounds.length > 500) {
    // All rows in this bounding range were read before filtering.
    return [{ ...sheet, range: `${first}${bounds[0].first}:${last}${bounds.at(-1)!.last}` }]
  }
  return bounds.map((bound) => ({ ...sheet, range: `${first}${bound.first}:${last}${bound.last}` }))
}

async function loadRows(store: WorkbookStore, sheet: SheetRef, signal: AbortSignal): Promise<SheetPage> {
  const first = await store.readSheetPage({ ...sheet, offset: 0, limit: pageSize })
  if (first.sheet.rowCount > maxScanRows) throw new Error('这张表超过 50,000 行，请先筛出所需数据或缩小查询范围。')
  const rows = [...first.rows]
  for (let offset = pageSize; offset < first.sheet.rowCount; offset += pageSize) {
    signal.throwIfAborted()
    rows.push(...(await store.readSheetPage({ ...sheet, offset, limit: pageSize })).rows)
  }
  return { ...first, rows }
}

function unitFor(column: Column | undefined) {
  if (column?.label.includes('杯')) return '杯'
  if (column?.label.includes('元')) return '元'
  return undefined
}

function summarizeMetric(rows: DataRow[], metric: Metric) {
  if (metric.op === 'count') return { total: rows.length, missing: 0 }
  let sum = 0
  let count = 0
  for (const row of rows) {
    const value = valueAt(row, metric.columnId)
    if (typeof value !== 'number') continue
    sum += value
    count++
  }
  return { total: count > 0 ? sum : null, missing: rows.length - count }
}

function groupedRows(rows: DataRow[], groupBy: string[]) {
  const groups = new Map<string, { keys: CellValue[]; rows: DataRow[] }>()
  for (const row of rows) {
    const keys = groupBy.map((id) => valueAt(row, id))
    const key = JSON.stringify(keys)
    const bucket = groups.get(key)
    if (bucket) bucket.rows.push(row)
    else groups.set(key, { keys, rows: [row] })
  }
  return [...groups.values()]
}

function compareGroupKeys(left: CellValue[], right: CellValue[]) {
  for (const [index, value] of left.entries()) {
    const other = right[index]
    if (value === other) continue
    if (value === null) return 1
    if (other === null) return -1
    const order = typeof value === 'number' && typeof other === 'number'
      ? value - other
      : String(value).localeCompare(String(other), 'zh-CN', { numeric: true })
    if (order !== 0) return order
  }
  return 0
}

export async function queryTable(
  store: WorkbookStore, sheet: SheetRef, input: z.infer<typeof queryTableSchema>, signal: AbortSignal,
) {
  const page = input.range
    ? await store.readRange({ ...sheet, range: input.range })
    : await loadRows(store, sheet, signal)
  signal.throwIfAborted()
  const { columns } = page
  const groupBy = input.groupBy ?? []
  if (new Set(groupBy).size !== groupBy.length) throw new Error('分组列重复。')
  const groupColumns = groupBy.map((id) => getColumn(columns, id))
  const selectedFilters = input.filters ?? []
  for (const { columnId } of selectedFilters) getColumn(columns, columnId)
  const metricColumn = input.metric.op === 'sum' ? getColumn(columns, input.metric.columnId) : undefined
  const filtered = page.rows.filter((row) =>
    row.excelRow > page.sheet.headerRow
      && Object.values(row.values).some((value) => value !== null && value !== '')
      && matches(row, selectedFilters),
  )
  const groups = groupBy.length === 0 ? [{ keys: [], rows: filtered }] : groupedRows(filtered, groupBy)
  const computed = groups.map((group) => ({ keys: group.keys, ...summarizeMetric(group.rows, input.metric) }))
  computed.sort(input.sort === 'value_desc'
    ? (a, b) => (b.total ?? -Infinity) - (a.total ?? -Infinity)
    : (a, b) => compareGroupKeys(a.keys, b.keys))
  const result: QueryResult = {
    resultId: randomUUID(),
    columns: [
      ...groupColumns.map(({ id, label, kind }) => ({ key: id, label, kind })),
      { key: 'value', label: metricColumn ? `${metricColumn.label}合计` : '记录数', kind: 'number', unit: unitFor(metricColumn) },
    ],
    rows: computed.slice(0, input.limit ?? 366).map((entry) => ({
      ...Object.fromEntries(groupBy.map((id, index) => [id, entry.keys[index]])),
      value: entry.total,
    })),
    sources: sourcesFor(sheet, columns, filtered),
  }
  return {
    result,
    matchedRows: filtered.length,
    missingValues: computed.reduce((sum, group) => sum + group.missing, 0),
    groups: computed.length,
  }
}

function timeFor(date: string) {
  const time = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new Error(`日期无效：${date}`)
  }
  return time
}

function calendar(window: DateWindow) {
  const start = timeFor(window.from)
  const end = timeFor(window.to)
  const count = (end - start) / dayMs + 1
  if (count < 1 || count > 366) throw new Error('每段日期需要包含 1 至 366 天。')
  return Array.from({ length: count }, (_, index) => new Date(start + index * dayMs).toISOString().slice(0, 10))
}

function readPeriod(window: DateWindow, dates: string[], rows: DataRow[], dateId: string, metric: Metric) {
  const byDay = groupedRows(rows, [dateId])
  const daily = new Map(byDay.map(({ keys, rows }) => [String(keys[0]), summarizeMetric(rows, metric).total]))
  const { total, missing } = summarizeMetric(rows, metric)
  const summary: Period = { ...window, total, daysPresent: daily.size, daysExpected: dates.length }
  return { summary, daily, complete: daily.size === dates.length && missing === 0 && total !== null }
}

function difference(baseline: ReturnType<typeof readPeriod>, current: ReturnType<typeof readPeriod>, unit?: string): ChartComparison {
  const before = baseline.summary.total
  const after = current.summary.total
  const delta = baseline.complete && current.complete && before !== null && after !== null ? after - before : null
  return {
    baseline: baseline.summary,
    current: current.summary,
    absoluteChange: delta,
    percentChange: delta === null || !before ? null : delta * 100 / before,
    unit,
  }
}

export async function comparePeriods(
  store: WorkbookStore, sheet: SheetRef, input: z.infer<typeof comparePeriodsSchema>, signal: AbortSignal,
) {
  const baselineDates = calendar(input.baseline)
  const currentDates = calendar(input.current)
  const { columns, rows } = await loadRows(store, sheet, signal)
  signal.throwIfAborted()
  const dateColumn = getColumn(columns, input.dateColumnId)
  const metricColumn = getColumn(columns, input.valueColumnId)
  if (input.groupBy) getColumn(columns, input.groupBy)
  const selectedFilters = input.filters ?? []
  for (const { columnId } of selectedFilters) getColumn(columns, columnId)
  const metric = { op: 'sum', columnId: input.valueColumnId } as const
  const unit = unitFor(metricColumn)
  const beforeDays = new Set(baselineDates)
  const afterDays = new Set(currentDates)
  const matched = rows.filter((row) => {
    const date = valueAt(row, input.dateColumnId)
    return typeof date === 'string' && (beforeDays.has(date) || afterDays.has(date)) && matches(row, selectedFilters)
  })
  function compare(rows: DataRow[]) {
    const before = readPeriod(input.baseline, baselineDates, rows.filter((row) => beforeDays.has(String(valueAt(row, input.dateColumnId)))), input.dateColumnId, metric)
    const after = readPeriod(input.current, currentDates, rows.filter((row) => afterDays.has(String(valueAt(row, input.dateColumnId)))), input.dateColumnId, metric)
    return { before, after, comparison: difference(before, after, unit) }
  }
  const totals = compare(matched)
  const grouped = input.groupBy
    ? groupedRows(matched, [input.groupBy]).map((group) => ({ group: group.keys[0], ...compare(group.rows).comparison }))
    : []
  const result: QueryResult = {
    resultId: randomUUID(),
    columns: [
      { key: 'date', label: dateColumn.label, kind: 'date' },
      { key: 'value', label: metricColumn.label, kind: 'number', unit },
      { key: 'period', label: '周期', kind: 'text' },
    ],
    rows: [
      ...baselineDates.map((date) => ({ date, value: totals.before.daily.get(date) ?? null, period: '前期' })),
      ...currentDates.map((date) => ({ date, value: totals.after.daily.get(date) ?? null, period: '本期' })),
    ],
    sources: sourcesFor(sheet, [...columns].sort((a, b) => columnKey(a.id) - columnKey(b.id)), matched),
  }
  return {
    result,
    comparison: totals.comparison,
    grouped: grouped.sort((a, b) => Math.abs(b.absoluteChange ?? 0) - Math.abs(a.absoluteChange ?? 0)),
  }
}
