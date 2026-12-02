import type { ChartPayload } from '../../../../desktop/data-contract'
import type { ChartReference } from '../../../../desktop/context-contract'
import type { ChartModel } from './chart-model'

export type ChartSelection = { from: number; to: number; seriesIndex?: number; panelId?: string }
export type SeriesVisibility = Readonly<Record<number, boolean>>

export function chartReferenceTsv(reference: ChartReference): string {
  const cell = (value: unknown) => String(value ?? '').replace(/[\t\r\n]/g, ' ')
  const header = reference.columns.map(({ label, unit }) => cell(unit && !label.endsWith(`（${unit}）`) && !label.endsWith(`(${unit})`) ? `${label}（${unit}）` : label))
  return [header.join('\t'), ...reference.rows.map((row) => reference.columns.map((column) => cell(row[column.key])).join('\t'))].join('\n')
}

/** Keep the original dimension values: display labels can collide or rename comparison series. */
export function chartReference(payload: ChartPayload, model: ChartModel, selection: ChartSelection, visibility: SeriesVisibility = {}): ChartReference | null {
  const start = Math.min(selection.from, selection.to)
  const end = Math.max(selection.from, selection.to)
  const categories = new Set(model.categoryValues.slice(start, end + 1))
  const selectedSeries = model.series.filter((entry) => (selection.seriesIndex === undefined || selection.seriesIndex === entry.index)
    && (!selection.panelId || entry.panelId === selection.panelId) && visibility[entry.index] !== false)
  if (!selectedSeries.length) return null
  const matches = (entry: typeof model.series[number], row: typeof payload.result.rows[number]) => !payload.spec.seriesKey || (row[payload.spec.seriesKey] ?? null) === entry.key
  const keys = new Set([payload.spec.xKey, ...selectedSeries.map((entry) => entry.yKey), ...(payload.spec.seriesKey ? [payload.spec.seriesKey] : [])])
  const columns = payload.result.columns.filter((column) => keys.has(column.key))
  const rows = payload.result.rows.filter((row) => categories.has(row[payload.spec.xKey] ?? null)
    && selectedSeries.some((entry) => matches(entry, row)))
    .map((row) => Object.fromEntries(columns.filter((column) => !model.series.some((entry) => entry.yKey === column.key)
      || selectedSeries.some((entry) => entry.yKey === column.key && matches(entry, row))).map((column) => [column.key, row[column.key] ?? null])))
  if (!rows.length || rows.length > 2_000) return null
  const range = start === end ? model.categories[start] : `${model.categories[start]} 至 ${model.categories[end]}`
  return {
    id: crypto.randomUUID(), kind: 'chart', chartId: payload.chartId, title: model.title, resultId: payload.result.resultId,
    columns: columns.map((column) => ({ ...column })), rows, sources: payload.result.sources.map((source) => ({ ...source })),
    label: `${range} · ${[...new Set(selectedSeries.map((entry) => entry.name))].join(' / ')} · ${rows.length} 条数据`,
  }
}
