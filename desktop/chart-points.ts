import type { CellValue, ChartSpec, QueryResult } from './data-contract.js'

export const isoDay = /^\d{4}-\d{2}-\d{2}$/

export function isDay(value: CellValue): value is string {
  return typeof value === 'string' && isoDay.test(value)
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function collectChartPoints(result: QueryResult, spec: ChartSpec) {
  const xColumn = result.columns.find((column) => column.key === spec.xKey)
  const yColumn = result.columns.find((column) => column.key === spec.yKey)
  const seriesColumn = result.columns.find((column) => column.key === spec.seriesKey)
  if (spec.resultId !== result.resultId || !xColumn || !yColumn || spec.seriesKey && !seriesColumn) {
    return '图表需要的字段或查询结果已不可用。'
  }
  if (spec.xKey === spec.yKey) return '横轴和数值需选择不同的列。'

  const present = result.rows.map((row) => row[spec.xKey]).filter((value) => value != null)
  const dateAxis = xColumn.kind === 'date' || present.length > 0 && present.every(isDay)
  const categories = new Set<CellValue>()
  const groups = new Map<CellValue, Map<CellValue, number | null>>()
  let hasNumericPoint = false

  for (const row of result.rows) {
    const x = row[spec.xKey] ?? null
    if (dateAxis && !isDay(x)) continue
    const group = spec.seriesKey ? row[spec.seriesKey] ?? null : yColumn.label
    const points = groups.get(group) ?? new Map<CellValue, number | null>()
    if (points.has(x)) return '同一横轴位置有多条记录。请先汇总数据，或按另一列拆分序列。'
    const value = row[spec.yKey]
    const y = isFiniteNumber(value) ? value : null
    if (y !== null) hasNumericPoint = true
    points.set(x, y)
    groups.set(group, points)
    categories.add(x)
  }

  if (!hasNumericPoint) return '查询结果中没有可绘制的数值。'
  return { xColumn, yColumn, dateAxis, categories, groups }
}
