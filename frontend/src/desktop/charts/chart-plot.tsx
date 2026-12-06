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
const axisInk = '#6b7280'
const axisLineColor = '#e9ebef'
const splitLineColor = '#f2f4f7'
const selectionFill = 'rgba(20,71,230,0.08)'
/** Keep in sync with grid.bottom so the floating selection toolbar lands on the plot edge. */
const plotBottomInset = 34

const allVisible: SeriesVisibility = {}
export type ChartSelectionAnchor = { x: number; y: number }
const escapeTooltip = (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)

function channels(color: string) {
  const hex = color.replace('#', '')
  return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
}

/** Nudge a series colour toward white so bars read as one lit surface instead of flat blocks. */
function tint(color: string, ratio: number) {
  const [red, green, blue] = channels(color)
  const blend = (channel: number) => Math.round(channel + (255 - channel) * ratio).toString(16).padStart(2, '0')
  return `#${blend(red)}${blend(green)}${blend(blue)}`
}

function alpha(color: string, opacity: number) {
  const [red, green, blue] = channels(color)
  return `rgba(${red},${green},${blue},${opacity})`
}

function fill(color: string, horizontal: boolean) {
  return {
    type: 'linear' as const, x: 0, y: 0, x2: horizontal ? 1 : 0, y2: horizontal ? 0 : 1,
    colorStops: horizontal
      ? [{ offset: 0, color }, { offset: 1, color: tint(color, 0.24) }]
      : [{ offset: 0, color: tint(color, 0.24) }, { offset: 1, color }],
  }
}

export function buildChartOption(model: ChartModel, comparison?: ChartComparison, selection?: ChartSelection | null, visibility: SeriesVisibility = allVisible, animate = true): PlotOption {
  const { categories, dateAxis, series } = model
  const horizontal = model.orientation === 'horizontal'
  const current = comparison?.current
  const firstIndex = comparison ? categories.indexOf(comparison.current.from) : -1
  const lastIndex = comparison ? categories.indexOf(comparison.current.to) : -1
  const stacked = new Map<string, number[]>()
  for (const entry of series) {
    if (!entry.stack) continue
    const members = stacked.get(entry.stack)
    if (members) members.push(entry.index)
    else stacked.set(entry.stack, [entry.index])
  }
  const isStackTop = (entry: (typeof series)[number]) => {
    const members = entry.stack ? stacked.get(entry.stack) : undefined
    if (!members) return true
    const visible = members.filter((member) => visibility[member] !== false)
    return (visible.at(-1) ?? members.at(-1)) === entry.index
  }
  const singleLine = series.length === 1 && series[0].type === 'line' && !series[0].stack
  const chartSeries = series.map((entry, index): LineSeriesOption | BarSeriesOption => {
    const { values, color, unit, type } = entry
    const selected = selection && (!selection.panelId || selection.panelId === model.panelId)
      && (selection.seriesIndex === undefined ? entry.index === series.find((candidate) => visibility[candidate.index] !== false)?.index : selection.seriesIndex === entry.index)
    const from = selected ? Math.min(selection.from, selection.to) : firstIndex
    const to = selected ? Math.max(selection.from, selection.to) : lastIndex
    const shadeCurrent = type === 'line' && dateAxis && current && firstIndex >= 0 && lastIndex >= 0 && index === 0
    const area: Pick<LineSeriesOption, 'markArea'> = selected || shadeCurrent ? { markArea: { silent: true, itemStyle: { color: selected ? selectionFill : 'rgba(20,71,230,0.04)' }, data: [[
      horizontal ? { yAxis: from } : { xAxis: from }, horizontal ? { yAxis: to } : { xAxis: to },
    ]] } } : {}
    const common = {
      id: `series-${entry.index}`, name: legendName(entry), data: values, ...(horizontal ? { xAxisIndex: entry.axis === 'right' ? 1 : 0 } : { yAxisIndex: entry.axis === 'right' ? 1 : 0 }),
      tooltip: { valueFormatter: (value: unknown) => isFiniteNumber(value) ? formatValue(value, unit) : '无数值' },
      ...area,
    }
    if (type === 'bar') {
      const roundValueEnd = isStackTop(entry) || !entry.stack
      // Stacked segments restart their own gradient, which reads as a seam at every boundary,
      // so only standalone bars get the lit-surface gradient.
      const colorStyle = entry.stack ? color : fill(color, horizontal)
      return { ...common, type: 'bar', stack: entry.stack ? `${entry.panelId}:${entry.axis}:${entry.stack}` : undefined,
        barMaxWidth: horizontal ? 28 : 46, itemStyle: { color: colorStyle, borderRadius: roundValueEnd ? (horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]) : 0 },
        emphasis: { itemStyle: { color: entry.stack ? tint(color, 0.1) : fill(tint(color, 0.12), horizontal) } },
        label: { show: horizontal && !entry.stack, position: 'right', color: axisInk, fontSize: 11, formatter: (params) => isFiniteNumber(params.value) ? formatValue(params.value) : '' },
      }
    }
    return { ...common, type: 'line', connectNulls: false, showSymbol: categories.length <= 60, symbol: 'circle', symbolSize: 7,
      lineStyle: { color, width: 2.5, cap: 'round' }, itemStyle: { color, borderColor: '#fff', borderWidth: 1.5 },
      ...(singleLine && !horizontal ? { areaStyle: { color: {
        type: 'linear' as const, x: 0, y: 0, x2: 0, y2: 1,
        colorStops: [{ offset: 0, color: alpha(color, 0.22) }, { offset: 1, color: alpha(color, 0) }],
      } } } : {}),
    }
  })
  const oneYear = dateAxis && categories[0]?.slice(0, 4) === categories.at(-1)?.slice(0, 4)
  const categoryAxis = {
    type: 'category' as const, data: categories, ...(horizontal ? { inverse: true } : {}),
    axisLine: { lineStyle: { color: axisLineColor } }, axisTick: { show: false },
    axisLabel: { color: axisInk, fontSize: 11, margin: 12, hideOverlap: true, showMaxLabel: true, showMinLabel: true, width: horizontal ? 92 : oneYear ? 56 : 90, overflow: 'truncate' as const, formatter: oneYear ? shortDate : undefined },
  }
  const hasRight = series.some((entry) => entry.axis === 'right')
  const valueAxes = (hasRight ? ['left', 'right'] : ['left']).map((axis, index) => {
    const metrics = series.filter((entry) => entry.axis === axis)
    return {
      type: 'value' as const, position: horizontal ? index ? 'top' as const : 'bottom' as const : index ? 'right' as const : 'left' as const,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: axisInk, fontSize: 11, margin: 10, hideOverlap: true, formatter: (value: number) => formatValue(value) },
      splitLine: { show: index === 0, lineStyle: { color: splitLineColor } }, splitNumber: 4,
    }
  })
  const axisPointer = series.every((entry) => entry.type === 'bar')
    ? { type: 'shadow' as const, shadowStyle: { color: 'rgba(17,24,39,0.035)' }, label: { backgroundColor: '#111827', color: '#fff', fontSize: 11, borderRadius: 4, padding: [4, 7] } }
    : { type: 'line' as const, lineStyle: { color: '#c8cdd6', width: 1, type: 'dashed' as const }, label: { backgroundColor: '#111827', color: '#fff', fontSize: 11, borderRadius: 4, padding: [4, 7] } }
  return {
    animation: animate, animationDuration: 520, animationEasing: 'cubicOut', animationDurationUpdate: 220,
    textStyle: { fontFamily, color: axisInk },
    legend: { show: false, data: series.map(legendName), selected: Object.fromEntries(series.map((entry) => [legendName(entry), visibility[entry.index] !== false])) },
    grid: { left: horizontal ? 96 : 52, right: horizontal ? 64 : hasRight ? 52 : 24, top: hasRight && horizontal ? 42 : 20, bottom: plotBottomInset, outerBounds: { left: 4, right: 4, top: 2, bottom: 2 } },
    tooltip: { trigger: 'axis', renderMode: 'html', confine: true, backgroundColor: '#fff', borderColor: '#eceef2', borderWidth: 1, padding: [10, 12], textStyle: { color: '#262626', fontFamily, fontSize: 12 },
      extraCssText: 'border-radius:10px;box-shadow:0 10px 28px rgba(17,24,39,0.12);', axisPointer,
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
    // No `focus: 'series'` here: on a stacked chart it fades half of every column as soon as
    // the pointer rests on one segment, which reads as missing data instead of emphasis.
    emphasis: { focus: 'none', blurScope: 'coordinateSystem' },
    xAxis: horizontal ? valueAxes : categoryAxis, yAxis: horizontal ? categoryAxis : valueAxes, series: chartSeries,
  } as PlotOption
}

export function ChartPlot({ active = true, model, comparison, selection, onSelect, visibility = allVisible, onSelectionAnchorChange }: {
  active?: boolean; model: ChartModel; comparison?: ChartComparison; selection?: ChartSelection | null
  onSelect?: (selection: ChartSelection | null) => void; visibility?: SeriesVisibility
  onSelectionAnchorChange?: (anchor: ChartSelectionAnchor | null) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<EChartsType | null>(null)
  const syncAnchor = useRef(() => {})
  const refresh = useRef(() => {})
  const latest = useRef({ model, comparison, selection, onSelect, visibility, onSelectionAnchorChange })
  latest.current = { model, comparison, selection, onSelect, visibility, onSelectionAnchorChange }
  useEffect(() => {
    if (!active || !container.current) return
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
      let edge = horizontal ? 0 : element.clientHeight - plotBottomInset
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
    // Both effects and ResizeObserver use this path. Remember the inputs already
    // painted so a second effect cannot replace an entry animation in progress.
    let rendered: typeof latest.current | null = null
    const paint = () => {
      const chart = instance.current
      const next = latest.current
      if (!chart || rendered && rendered.model === next.model && rendered.comparison === next.comparison
        && rendered.selection === next.selection && rendered.visibility === next.visibility) return
      chart.setOption(buildChartOption(next.model, next.comparison, next.selection, next.visibility, rendered === null), { notMerge: true })
      rendered = next
    }
    const mountOrResize = () => {
      const width = element.clientWidth, height = element.clientHeight
      if (!width || !height) { syncAnchor.current(); return }
      if (instance.current) {
        // A ResizeObserver always reports the size the chart was just created at, and resizing
        // a chart that is still playing its entry animation stops the animation on the spot.
        // Only resize on a real size change so switching charts keeps the bars forming.
        if (instance.current.getWidth() !== width || instance.current.getHeight() !== height) instance.current.resize()
        paint(); syncAnchor.current(); return
      }
      const chart = init(element, undefined, { renderer: 'canvas' })
      instance.current = chart
      paint()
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
    refresh.current = mountOrResize
    const observer = new ResizeObserver(mountOrResize)
    observer.observe(element); mountOrResize()
    // Recreate only the canvas when the page is reopened; selection and legend
    // state stay in React. Hidden charts never consume their entry animation.
    return () => {
      observer.disconnect(); instance.current?.dispose(); instance.current = null
      refresh.current = () => {}; syncAnchor.current = () => {}
    }
  }, [active])
  useEffect(() => {
    refresh.current()
  }, [active, model, comparison, selection, visibility])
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
