import { z } from 'zod'
import type { ChartSpec, QueryResult } from './data-contract.js'
import { collectChartPoints } from './chart-points.js'
import { cellValueSchema, rangeAddressSchema, revisionSchema } from './context-contract.js'

const key = z.string().min(1).max(128)
export const chartSeriesSchema = z.object({
  yKey: key, label: z.string().min(1).max(120).optional(), type: z.enum(['line', 'bar']).optional(),
  axis: z.enum(['left', 'right']).optional(), unit: z.string().max(40).optional(),
  stack: z.string().min(1).max(80).optional(), panelId: z.string().min(1).max(80).optional(),
})
export const chartSpecSchema = z.object({
  resultId: key, title: z.string().trim().min(1).max(160), type: z.enum(['line', 'bar', 'combo']),
  xKey: key, yKey: key, seriesKey: key.optional(), orientation: z.enum(['vertical', 'horizontal']).optional(),
  series: z.array(chartSeriesSchema).min(1).max(12).optional(),
  panels: z.array(z.object({ id: z.string().min(1).max(80), title: z.string().min(1).max(160).optional() })).min(1).max(6).optional(),
})
export const queryResultSchema = z.object({
  resultId: key, scope: z.string().max(2000).optional(), revisions: z.record(key, revisionSchema).optional(),
  columns: z.array(z.object({ key, label: z.string().min(1).max(240), kind: z.enum(['text', 'number', 'date', 'boolean', 'mixed', 'empty']), unit: z.string().max(40).optional() })).min(1).max(50),
  rows: z.array(z.record(key, cellValueSchema)).min(1).max(10_000),
  sources: z.array(z.object({ fileId: key, sheetId: key, range: rangeAddressSchema })).max(32),
}).superRefine((result, context) => {
  if (new Set(result.columns.map((column) => column.key)).size !== result.columns.length) context.addIssue({ code: 'custom', message: '数据列 key 不能重复。' })
  const columns = new Set(result.columns.map((column) => column.key))
  if (result.rows.some((row) => Object.keys(row).some((name) => !columns.has(name)))) context.addIssue({ code: 'custom', message: '数据行包含未登记的列。' })
})

export function chartMetrics(spec: ChartSpec) {
  return (spec.series?.length ? spec.series : [{ yKey: spec.yKey }]).map((metric) => ({
    ...metric, type: metric.type ?? (spec.type === 'combo' ? 'line' : spec.type),
    axis: metric.axis ?? 'left', panelId: metric.panelId ?? 'main',
  }))
}

/** Shared by persisted charts and the renderer; reject ambiguous values before publication. */
export function validateChartSpec(result: QueryResult, spec: ChartSpec): string | undefined {
  const parsed = chartSpecSchema.safeParse(spec)
  if (!parsed.success) return parsed.error.issues[0]?.message ?? '图表设置无效。'
  const metrics = chartMetrics(spec)
  const panels = new Set(spec.panels?.map((panel) => panel.id) ?? [])
  if (spec.panels && panels.size !== spec.panels.length) return '图表面板 ID 不能重复。'
  const units = new Map<string, string>()
  let plotted = 0
  for (const metric of metrics) {
    if (spec.panels && metric.panelId !== 'main' && !panels.has(metric.panelId)) return '指标指定的面板不存在。'
    if (metric.stack && metric.type !== 'bar') return '只有柱形指标可以堆叠。'
    const column = result.columns.find((entry) => entry.key === metric.yKey)
    if (!column) return '图表需要的数值列已不可用。'
    const unit = metric.unit ?? column.unit ?? ''
    const axis = `${metric.panelId}:${metric.axis}`
    if (units.has(axis) && units.get(axis) !== unit) return '同一数值轴的指标单位必须一致，请使用双轴或拆分面板。'
    units.set(axis, unit)
    const points = collectChartPoints(result, { ...spec, yKey: metric.yKey })
    if (typeof points === 'string') return points
    plotted += points.groups.size
  }
  if (plotted > 48) return '图表序列过多，请先筛选或汇总至 48 个以内。'
  return undefined
}
