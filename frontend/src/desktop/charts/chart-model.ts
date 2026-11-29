import type { CellValue, ChartPayload, ChartSpec, Period } from '../../../../desktop/data-contract'
import { collectChartPoints, isDay, isoDay } from '../../../../desktop/chart-points'

export { isFiniteNumber } from '../../../../desktop/chart-points'
const millisecondsPerDay = 86_400_000
const seriesColors = ['#1447e6', '#32775c', '#8261aa', '#9c642a', '#287990', '#a45372']
export const baselineColor = '#777f90'
export const currentColor = '#1447e6'

export type PlottedSeries = {
  key: CellValue
  name: string
  values: (number | null)[]
  color: string
}

export type ChartModel = {
  title: string
  type: ChartSpec['type']
  xLabel: string
  yLabel: string
  unit: string
  dateAxis: boolean
  categories: string[]
  categoryValues: CellValue[]
  series: PlottedSeries[]
  hasGaps: boolean
}

function displayKey(key: CellValue) {
  if (key == null || key === '') return '（空白）'
  if (typeof key === 'boolean') return key ? '是' : '否'
  return String(key)
}

function addPeriodDays(categories: Set<CellValue>, period: Period) {
  if (!isDay(period.from) || !isDay(period.to)) return
  const from = Date.parse(period.from)
  const to = Date.parse(period.to)
  const distance = (to - from) / millisecondsPerDay
  if (!Number.isInteger(distance) || distance < 0 || distance > 366) return
  for (let day = from; day <= to; day += millisecondsPerDay) {
    categories.add(new Date(day).toISOString().slice(0, 10))
  }
}

export function buildChartModel(payload: ChartPayload): ChartModel | string {
  const { spec, result, comparison } = payload
  if (spec.type !== 'line' && spec.type !== 'bar') return '当前图表类型不可用。'
  const points = collectChartPoints(result, spec)
  if (typeof points === 'string') return points
  const { xColumn, yColumn, dateAxis, categories, groups } = points

  if (dateAxis && comparison) {
    addPeriodDays(categories, comparison.baseline)
    addPeriodDays(categories, comparison.current)
  }
  const orderedCategories = [...categories]
  if (dateAxis) orderedCategories.sort((left, right) => String(left).localeCompare(String(right)))

  const orderedGroups = [...groups.entries()]
  if (comparison) {
    const displayOrder = (key: CellValue) => key === '前期' ? 0 : key === '本期' ? 1 : 2
    orderedGroups.sort(([left], [right]) => displayOrder(left) - displayOrder(right))
  }
  const series = orderedGroups.map(([key, points], index): PlottedSeries => {
    const period = key === '前期' ? comparison?.baseline : key === '本期' ? comparison?.current : undefined
    return {
      key,
      name: period ? `${key === '前期' ? '前' : '后'} ${period.daysExpected} 天` : displayKey(key),
      values: orderedCategories.map((category) => points.get(category) ?? null),
      color: comparison && key === '前期' ? baselineColor : comparison && key === '本期' ? currentColor
        : seriesColors[index % seriesColors.length],
    }
  })
  return {
    title: spec.title.trim() || yColumn.label,
    type: spec.type,
    xLabel: xColumn.label,
    yLabel: yColumn.label,
    unit: yColumn.unit || comparison?.unit || '',
    dateAxis,
    categories: orderedCategories.map(displayKey),
    categoryValues: orderedCategories,
    series,
    hasGaps: orderedCategories.some((_, index) => series.every(({ values }) => values[index] === null)),
  }
}

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const percentages = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

export function formatValue(value: number, unit?: string) {
  return `${numbers.format(value)}${unit ? ` ${unit}` : ''}`
}

export function formatChange(value: number, unit?: string) {
  const sign = value < 0 ? '−' : value > 0 ? '+' : ''
  return sign + formatValue(Math.abs(value), unit)
}

export function formatPercentChange(value: number) {
  const sign = value < 0 ? '−' : value > 0 ? '+' : ''
  return `${sign}${percentages.format(Math.abs(value))}%`
}

export function shortDate(value: string) {
  if (!isoDay.test(value)) return value
  const [, month, day] = value.split('-')
  return `${Number(month)}/${Number(day)}`
}

export function periodDates(period: Period) {
  if (period.from === period.to) return shortDate(period.from)
  const showYear = period.from.slice(0, 4) !== period.to.slice(0, 4)
  return showYear ? `${period.from} 至 ${period.to}` : `${shortDate(period.from)}–${shortDate(period.to)}`
}
