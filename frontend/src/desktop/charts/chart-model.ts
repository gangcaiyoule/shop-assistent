import type { CellValue, ChartPayload, ChartSpec, Period } from '../../../../desktop/data-contract'
import { collectChartPoints, isDay, isFiniteNumber, isoDay } from '../../../../desktop/chart-points'
import { chartMetrics, validateChartSpec } from '../../../../desktop/chart-spec'

export { isFiniteNumber } from '../../../../desktop/chart-points'
const millisecondsPerDay = 86_400_000
const seriesColors = ['#1447e6', '#32775c', '#8261aa', '#9c642a', '#287990', '#a45372']
export const baselineColor = '#777f90'
export const currentColor = '#1447e6'

export type PlottedSeries = {
  key: CellValue
  name: string
  values: (number | null)[]
  valueStates: ('value' | 'empty' | 'missing')[]
  color: string
  index: number
  yKey: string
  type: 'line' | 'bar'
  axis: 'left' | 'right'
  unit: string
  stack?: string
  panelId: string
  metricLabel: string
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
  orientation: 'vertical' | 'horizontal'
  panels: { id: string; title: string; seriesIndices: number[] }[]
  panelId?: string
}

/** ECharts legend names must stay unique even when business labels repeat. */
export function legendName(series: PlottedSeries) { return `${series.index}:${series.name}` }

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
  const invalid = validateChartSpec(result, spec)
  if (invalid) return invalid
  const metrics = chartMetrics(spec)
  const collected = metrics.map((metric) => ({ metric, points: collectChartPoints(result, { ...spec, yKey: metric.yKey }) }))
  const first = collected[0].points
  if (typeof first === 'string') return first
  const { xColumn, yColumn, dateAxis } = first
  const categories = new Set(first.categories)
  for (const { points } of collected) if (typeof points !== 'string') for (const category of points.categories) categories.add(category)

  if (dateAxis && comparison) {
    addPeriodDays(categories, comparison.baseline)
    addPeriodDays(categories, comparison.current)
  }
  const orderedCategories = [...categories]
  if (dateAxis) orderedCategories.sort((left, right) => String(left).localeCompare(String(right)))

  const series: PlottedSeries[] = []
  for (const { metric, points: values } of collected) {
    if (typeof values === 'string') return values
    const presence = new Map<CellValue, Map<CellValue, 'value' | 'empty' | 'missing'>>()
    for (const row of result.rows) {
      const group = spec.seriesKey ? row[spec.seriesKey] ?? null : values.yColumn.label
      const states = presence.get(group) ?? new Map<CellValue, 'value' | 'empty' | 'missing'>()
      states.set(row[spec.xKey] ?? null, isFiniteNumber(row[metric.yKey]) ? 'value' : Object.hasOwn(row, metric.yKey) && row[metric.yKey] !== undefined ? 'empty' : 'missing')
      presence.set(group, states)
    }
    const groups = [...values.groups.entries()]
    if (comparison) {
      const order = (key: CellValue) => key === '前期' ? 0 : key === '本期' ? 1 : 2
      groups.sort(([left], [right]) => order(left) - order(right))
    }
    for (const [key, points] of groups) {
      const index = series.length
      const period = key === '前期' ? comparison?.baseline : key === '本期' ? comparison?.current : undefined
      const groupLabel = period ? `${key === '前期' ? '前' : '后'} ${period.daysExpected} 天` : displayKey(key)
      const metricLabel = metric.label ?? values.yColumn.label
      series.push({
        key, index, yKey: metric.yKey, type: metric.type, axis: metric.axis, unit: metric.unit ?? values.yColumn.unit ?? comparison?.unit ?? '',
        stack: metric.stack, panelId: metric.panelId, metricLabel,
        name: spec.seriesKey ? metrics.length > 1 ? `${metricLabel} · ${groupLabel}` : groupLabel : metricLabel,
        values: orderedCategories.map((category) => points.get(category) ?? null),
        valueStates: orderedCategories.map((category) => presence.get(key)?.get(category) ?? 'missing'),
        color: comparison && metrics.length === 1 && key === '前期' ? baselineColor : comparison && metrics.length === 1 && key === '本期' ? currentColor : seriesColors[index % seriesColors.length],
      })
    }
  }
  const panelIds = [...new Set(series.map((entry) => entry.panelId))]
  const panels = panelIds.map((id) => ({ id, title: spec.panels?.find((panel) => panel.id === id)?.title ?? '', seriesIndices: series.filter((entry) => entry.panelId === id).map((entry) => entry.index) }))
  const metricLabels = [...new Set(series.map((entry) => entry.metricLabel))]
  return {
    title: spec.title.trim() || yColumn.label,
    type: spec.type,
    xLabel: xColumn.label,
    yLabel: metricLabels.join(' / '),
    unit: yColumn.unit || comparison?.unit || '',
    dateAxis,
    categories: orderedCategories.map(displayKey),
    categoryValues: orderedCategories,
    series,
    hasGaps: orderedCategories.some((_, index) => series.every(({ values }) => values[index] === null)),
    orientation: spec.orientation ?? 'vertical', panels,
  }
}

export function chartPanelModels(model: ChartModel): ChartModel[] {
  return model.panels.map((panel) => ({ ...model, panelId: panel.id,
    title: panel.title || model.title, series: model.series.filter((entry) => panel.seriesIndices.includes(entry.index)),
    yLabel: [...new Set(model.series.filter((entry) => panel.seriesIndices.includes(entry.index)).map((entry) => entry.metricLabel))].join(' / '),
  }))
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
