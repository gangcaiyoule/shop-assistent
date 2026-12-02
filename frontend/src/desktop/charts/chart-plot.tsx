import { useEffect, useRef } from 'react'
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts'
import { GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, type GridComponentOption, type LegendComponentOption, type TooltipComponentOption } from 'echarts/components'
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { ChartComparison } from '../../../../desktop/data-contract'
import { formatValue, isFiniteNumber, legendName, shortDate, type ChartModel } from './chart-model'
import type { ChartSelection, SeriesVisibility } from './chart-selection'

use([BarChart, LineChart, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])
type PlotOption = ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption | LegendComponentOption | TooltipComponentOption>
const fontFamily = 'Geist, Inter, system-ui, "Segoe UI", "Microsoft YaHei", sans-serif'
const axisInk = '#5f6878'

const allVisible: SeriesVisibility = {}
export type ChartSelectionAnchor = { x: number; y: number }
const escapeTooltip = (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)

export function buildChartOption(model: ChartModel, comparison?: ChartComparison, selection?: ChartSelection | null, visibility: SeriesVisibility = allVisible): PlotOption {
  const { categories, dateAxis, series } = model
  const horizontal = model.orientation === 'horizontal'
  const current = comparison?.current
  const firstIndex = comparison ? categories.indexOf(comparison.current.from) : -1
  const lastIndex = comparison ? categories.indexOf(comparison.current.to) : -1
  const chartSeries = series.map((entry, index): LineSeriesOption | BarSeriesOption => {
    const { values, color, unit, type } = entry
    const selected = selection && (!selection.panelId || selection.panelId === model.panelId)
      && (selection.seriesIndex === undefined ? entry.index === series.find((candidate) => visibility[candidate.index] !== false)?.index : selection.seriesIndex === entry.index)
    const from = selected ? Math.min(selection.from, selection.to) : firstIndex
    const to = selected ? Math.max(selection.from, selection.to) : lastIndex
    const shadeCurrent = type === 'line' && dateAxis && current && firstIndex >= 0 && lastIndex >= 0 && index === 0
    const area: Pick<LineSeriesOption, 'markArea'> = selected || shadeCurrent ? { markArea: { silent: true, itemStyle: { color: selected ? 'rgba(20,71,230,0.10)' : 'rgba(20,71,230,0.05)' }, data: [[
      horizontal ? { yAxis: from } : { xAxis: from }, horizontal ? { yAxis: to } : { xAxis: to },
    ]] } } : {}
    const common = {
      id: `series-${entry.index}`, name: legendName(entry), data: values, ...(horizontal ? { xAxisIndex: entry.axis === 'right' ? 1 : 0 } : { yAxisIndex: entry.axis === 'right' ? 1 : 0 }),
      tooltip: { valueFormatter: (value: unknown) => isFiniteNumber(value) ? formatValue(value, unit) : '无数值' },
      ...area,
    }
    if (type === 'bar') return { ...common, type: 'bar', stack: entry.stack ? `${entry.panelId}:${entry.axis}:${entry.stack}` : undefined, barMaxWidth: 30, itemStyle: { color, borderRadius: 2 },
      label: { show: horizontal && !entry.stack, position: 'right', color: axisInk, fontSize: 11, formatter: (params) => isFiniteNumber(params.value) ? formatValue(params.value) : '' },
    }
    return { ...common, type: 'line', connectNulls: false, showSymbol: categories.length <= 60, symbol: 'emptyCircle', symbolSize: 6, lineStyle: { color, width: 2.5 }, itemStyle: { color } }
  })
  const oneYear = dateAxis && categories[0]?.slice(0, 4) === categories.at(-1)?.slice(0, 4)
  const categoryAxis = {
    type: 'category' as const, data: categories, ...(horizontal ? { inverse: true } : {}),
    axisLine: { lineStyle: { color: '#cbd1de' } }, axisTick: { show: false },
    axisLabel: { color: axisInk, margin: 10, hideOverlap: true, showMaxLabel: true, showMinLabel: true, width: horizontal ? 92 : oneYear ? 56 : 90, overflow: 'truncate' as const, formatter: oneYear ? shortDate : undefined },
  }
  const hasRight = series.some((entry) => entry.axis === 'right')
  const valueAxes = (hasRight ? ['left', 'right'] : ['left']).map((axis, index) => {
    const metrics = series.filter((entry) => entry.axis === axis)
    const unit = metrics[0]?.unit ?? ''
    const label = [...new Set(metrics.map((entry) => entry.metricLabel))].join(' / ')
    return {
      type: 'value' as const, name: unit || label, position: horizontal ? index ? 'top' as const : 'bottom' as const : index ? 'right' as const : 'left' as const,
      nameTextStyle: { color: axisInk }, axisLabel: { color: axisInk, hideOverlap: true, formatter: (value: number) => formatValue(value) },
      splitLine: { show: index === 0, lineStyle: { color: '#edf0f4' } }, splitNumber: 4,
    }
  })
  return {
    animation: false, textStyle: { fontFamily, color: axisInk },
    legend: { show: false, data: series.map(legendName), selected: Object.fromEntries(series.map((entry) => [legendName(entry), visibility[entry.index] !== false])) },
    grid: { left: horizontal ? 96 : 52, right: horizontal ? 64 : hasRight ? 52 : 24, top: hasRight && horizontal ? 42 : 32, bottom: 42, outerBounds: { left: 4, right: 4, top: 2, bottom: 2 } },
    tooltip: { trigger: 'axis', renderMode: 'html', confine: true, backgroundColor: '#fff', borderColor: '#e5e5e5', textStyle: { color: '#262626', fontFamily, fontSize: 12 }, axisPointer: { type: series.every((entry) => entry.type === 'bar') ? 'shadow' : 'line' },
      formatter: (input: unknown) => {
        const points = (Array.isArray(input) ? input : [input]) as { seriesIndex?: number; dataIndex?: number; axisValue?: unknown }[]
        const categoryIndex = points[0]?.dataIndex ?? categories.indexOf(String(points[0]?.axisValue ?? ''))
        const rows = series.flatMap((entry) => {
          if (visibility[entry.index] === false || categoryIndex < 0) return []
          const value = entry.values[categoryIndex]
          const text = isFiniteNumber(value) ? formatValue(value, entry.unit) : entry.valueStates[categoryIndex] === 'empty' ? '空值' : '缺失'
          return [`<div class="chart-tooltip-row"><span><i style="background:${entry.color}"></i>${escapeTooltip(entry.name)}</span><strong>${escapeTooltip(text)}</strong></div>`]
        })
        return rows.length ? `<div class="chart-tooltip-title">${escapeTooltip(points[0]?.axisValue ?? '')}</div>${rows.join('')}` : ''
      },
    },
    xAxis: horizontal ? valueAxes : categoryAxis, yAxis: horizontal ? categoryAxis : valueAxes, series: chartSeries,
  } as PlotOption
}

export function ChartPlot({ model, comparison, selection, onSelect, visibility = allVisible, onSelectionAnchorChange }: {
  model: ChartModel; comparison?: ChartComparison; selection?: ChartSelection | null
  onSelect?: (selection: ChartSelection | null) => void; visibility?: SeriesVisibility
  onSelectionAnchorChange?: (anchor: ChartSelectionAnchor | null) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<EChartsType | null>(null)
  const syncAnchor = useRef(() => {})
  const latest = useRef({ model, comparison, selection, onSelect, visibility, onSelectionAnchorChange })
  latest.current = { model, comparison, selection, onSelect, visibility, onSelectionAnchorChange }
  useEffect(() => {
    if (!container.current) return
    const element = container.current
    syncAnchor.current = () => {
      const chart = instance.current
      const { model, selection, visibility, onSelectionAnchorChange } = latest.current
      if (!onSelectionAnchorChange) return
      const selectedSeries = model.series.filter((series) => visibility[series.index] !== false && (selection?.seriesIndex === undefined || selection.seriesIndex === series.index))
      if (!chart || !element.clientWidth || !element.clientHeight || !selection || selection.panelId && selection.panelId !== model.panelId || !selectedSeries.length) {
        onSelectionAnchorChange(null); return
      }
      const horizontal = model.orientation === 'horizontal'
      const first = Math.max(0, Math.min(selection.from, selection.to))
      const last = Math.min(model.categories.length - 1, Math.max(selection.from, selection.to))
      const axis = horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 }
      const from = Number(chart.convertToPixel(axis, first)), to = Number(chart.convertToPixel(axis, last))
      let edge = horizontal ? 0 : element.clientHeight - 42
      for (const series of selectedSeries) {
        const seriesIndex = model.series.indexOf(series)
        for (let index = first; index <= last; index++) {
          const value = series.values[index]
          if (!isFiniteNumber(value)) continue
          const point = chart.convertToPixel({ seriesIndex }, horizontal ? [value, index] : [index, value])
          if (!Array.isArray(point) || !point.every(Number.isFinite)) continue
          edge = horizontal ? Math.max(edge, point[0]) : Math.min(edge, point[1])
        }
      }
      const x = horizontal ? edge || element.clientWidth / 2 : (from + to) / 2
      const y = horizontal ? (from + to) / 2 : edge
      onSelectionAnchorChange(Number.isFinite(x) && Number.isFinite(y)
        ? { x: Math.max(16, Math.min(element.clientWidth - 16, x)), y: Math.max(28, Math.min(element.clientHeight - 32, y)) } : null)
    }
    const mountOrResize = () => {
      if (!element.clientWidth || !element.clientHeight) { syncAnchor.current(); return }
      if (instance.current) { instance.current.resize(); syncAnchor.current(); return }
      const chart = init(element, undefined, { renderer: 'canvas' })
      instance.current = chart
      chart.setOption(buildChartOption(latest.current.model, latest.current.comparison, latest.current.selection, latest.current.visibility), { notMerge: true })
      let start: { index: number; x: number; y: number } | null = null
      let dragged = false
      const categoryAt = (x: number, y: number) => {
        const position = chart.convertFromPixel({ gridIndex: 0 }, [x, y])
        const value = Array.isArray(position) ? position[latest.current.model.orientation === 'horizontal' ? 1 : 0] : position
        return Math.max(0, Math.min(latest.current.model.categories.length - 1, Math.round(Number(value))))
      }
      chart.on('click', (params) => {
        if (dragged || params.componentType !== 'series' || typeof params.dataIndex !== 'number') return
        const series = latest.current.model.series[params.seriesIndex ?? 0]
        latest.current.onSelect?.({ from: params.dataIndex, to: params.dataIndex, seriesIndex: series?.index, panelId: latest.current.model.panelId })
      })
      chart.getZr().on('mousedown', (event) => {
        dragged = false
        if (!chart.containPixel({ gridIndex: 0 }, [event.offsetX, event.offsetY])) return
        start = { index: categoryAt(event.offsetX, event.offsetY), x: event.offsetX, y: event.offsetY }
      })
      chart.getZr().on('mouseup', (event) => {
        if (!start) return
        dragged = latest.current.model.orientation === 'horizontal' ? Math.abs(event.offsetY - start.y) > 8 : Math.abs(event.offsetX - start.x) > 8
        if (dragged) latest.current.onSelect?.({ from: start.index, to: categoryAt(event.offsetX, event.offsetY), panelId: latest.current.model.panelId })
        start = null
      })
      chart.getZr().on('globalout', () => { start = null })
      syncAnchor.current()
    }
    const observer = new ResizeObserver(mountOrResize)
    observer.observe(element); mountOrResize()
    return () => { observer.disconnect(); instance.current?.dispose(); instance.current = null; syncAnchor.current = () => {} }
  }, [])
  useEffect(() => {
    instance.current?.setOption(buildChartOption(model, comparison, selection, visibility), { notMerge: true })
    syncAnchor.current()
  }, [model, comparison, selection, visibility])
  const description = `${model.title}，${model.orientation === 'horizontal' ? '纵轴' : '横轴'}为${model.xLabel}，数值指标为${model.yLabel}，共 ${model.categories.length} 个位置。`
  return <div className="dianzhi-chart-plot" ref={container} role="group" aria-roledescription="可选择的图表" aria-label={description}
    style={model.orientation === 'horizontal' ? { height: Math.max(340, Math.min(1000, model.categories.length * Math.max(32, model.series.length * 22 + 20) + 76)) } : undefined}
    tabIndex={onSelect ? 0 : undefined} onKeyDown={(event) => {
      if (!onSelect) return
      if (event.key === 'Escape') { onSelect(null); event.preventDefault(); return }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const current = selection?.to ?? -1
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? model.categories.length - 1 : Math.max(0, Math.min(model.categories.length - 1, current + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1)))
      onSelect({ from: event.shiftKey && selection ? selection.from : next, to: next, panelId: model.panelId })
    }} />
}
