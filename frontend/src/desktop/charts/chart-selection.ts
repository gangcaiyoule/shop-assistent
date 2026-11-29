import type { ChartPayload } from '../../../../desktop/data-contract'
import type { ChartReference } from '../../../../desktop/context-contract'
import type { ChartModel } from './chart-model'

export type ChartSelection = { from: number; to: number; seriesIndex?: number; panelId?: string }

/** Keep the original dimension values: display labels can collide or rename comparison series. */
export function chartReference(payload: ChartPayload, model: ChartModel, selection: ChartSelection): ChartReference | null {
  const start = Math.min(selection.from, selection.to)
  const end = Math.max(selection.from, selection.to)
  const categories = new Set(model.categoryValues.slice(start, end + 1))
  const series = selection.seriesIndex === undefined ? undefined : model.series[selection.seriesIndex]
  const selectedSeries = series ? [series] : model.series.filter((entry) => !selection.panelId || entry.panelId === selection.panelId)
  const keys = new Set([payload.spec.xKey, ...selectedSeries.map((entry) => entry.yKey), ...(payload.spec.seriesKey ? [payload.spec.seriesKey] : [])])
  const columns = payload.result.columns.filter((column) => keys.has(column.key))
  const rows = payload.result.rows.filter((row) => categories.has(row[payload.spec.xKey] ?? null)
    && (!series || !payload.spec.seriesKey || (row[payload.spec.seriesKey] ?? null) === series.key))
    .map((row) => Object.fromEntries(columns.map((column) => [column.key, row[column.key] ?? null])))
  if (!rows.length || rows.length > 2_000) return null
  const range = start === end ? model.categories[start] : `${model.categories[start]} 至 ${model.categories[end]}`
  return {
    id: crypto.randomUUID(), kind: 'chart', chartId: payload.chartId, title: model.title, resultId: payload.result.resultId,
    columns: columns.map((column) => ({ ...column })), rows, sources: payload.result.sources.map((source) => ({ ...source })),
    label: `${range} · ${series?.name ?? [...new Set(selectedSeries.map((entry) => entry.metricLabel))].join(' / ')} · ${rows.length} 条数据`,
  }
}
