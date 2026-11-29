import { useEffect, useRef } from 'react'
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts'
import {
  GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent,
  type GridComponentOption, type TooltipComponentOption,
} from 'echarts/components'
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { ChartComparison } from '../../../../desktop/data-contract'
import { formatValue, isFiniteNumber, shortDate, type ChartModel } from './chart-model'
import type { ChartSelection } from './chart-selection'

use([BarChart, LineChart, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])

type PlotOption = ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption | TooltipComponentOption>

const fontFamily = 'Geist, Inter, system-ui, "Segoe UI", "Microsoft YaHei", sans-serif'
const axisInk = '#5f6878'

function buildOption(model: ChartModel, comparison?: ChartComparison, selection?: ChartSelection | null): PlotOption {
  const { categories, dateAxis, series, type, unit } = model
  const current = comparison?.current
  const shadeCurrent = type === 'line' && dateAxis && current
    && categories.includes(current.from) && categories.includes(current.to)

  const chartSeries = series.map(({ name, values, color }, index): LineSeriesOption | BarSeriesOption => {
    const selectedArea: Partial<LineSeriesOption> = selection && (selection.seriesIndex === undefined || selection.seriesIndex === index) ? {
      markArea: { silent: true, itemStyle: { color: 'rgba(20, 71, 230, 0.10)' }, data: [[
        { xAxis: categories[Math.min(selection.from, selection.to)] }, { xAxis: categories[Math.max(selection.from, selection.to)] },
      ]] },
    } : {}
    if (type === 'bar') {
      return {
        type,
        name,
        data: values,
        barMaxWidth: 40,
        itemStyle: { color, borderRadius: [3, 3, 0, 0] },
        ...selectedArea,
      }
    }
    return {
      type,
      name,
      data: values,
      connectNulls: false,
      showSymbol: categories.length <= 60,
      symbol: 'emptyCircle',
      symbolSize: 6,
      lineStyle: { color, width: 2.5 },
      itemStyle: { color },
      ...(shadeCurrent && index === 0 ? {
        markArea: {
          silent: true,
          itemStyle: { color: 'rgba(20, 71, 230, 0.05)' },
          data: [[{ xAxis: current.from }, { xAxis: current.to }]],
        },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          lineStyle: { color: '#9caac7', type: 'dashed' },
          data: [{ xAxis: current.from }],
        },
      } : {}),
      ...selectedArea,
    }
  })
  const oneYear = dateAxis && categories[0].slice(0, 4) === categories.at(-1)?.slice(0, 4)

  return {
    animation: false,
    textStyle: { fontFamily, color: axisInk },
    grid: {
      left: 46,
      right: 14,
      top: unit ? 34 : 16,
      bottom: 36,
      outerBounds: { left: 4, right: 4, top: 2, bottom: 2 },
    },
    tooltip: {
      trigger: 'axis',
      renderMode: 'richText',
      confine: true,
      backgroundColor: '#fff',
      borderColor: '#dbe2f0',
      textStyle: { color: '#202b42', fontFamily, fontSize: 12 },
      axisPointer: { type: type === 'bar' ? 'shadow' : 'line' },
      valueFormatter: (value) => isFiniteNumber(value) ? formatValue(value, unit) : '无数值',
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisLine: { lineStyle: { color: '#cbd1de' } },
      axisTick: { show: false },
      axisLabel: {
        color: axisInk,
        margin: 10,
        hideOverlap: true,
        showMaxLabel: true,
        showMinLabel: true,
        width: oneYear ? 56 : 90,
        overflow: 'truncate',
        formatter: oneYear ? shortDate : undefined,
      },
    },
    yAxis: {
      type: 'value',
      name: unit,
      nameTextStyle: { color: axisInk, align: 'right' },
      axisLabel: { color: axisInk, formatter: (value: number) => formatValue(value) },
      splitLine: { lineStyle: { color: '#e5e9f2' } },
      splitNumber: 4,
    },
    series: chartSeries,
  }
}

export function ChartPlot({ model, comparison, selection, onSelect }: { model: ChartModel; comparison?: ChartComparison; selection?: ChartSelection | null; onSelect?: (selection: ChartSelection | null) => void }) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<EChartsType | null>(null)
  const latest = useRef({ model, comparison, selection, onSelect })
  latest.current = { model, comparison, selection, onSelect }

  useEffect(() => {
    if (!container.current) return
    const element = container.current
    const mountOrResize = () => {
      if (!element.clientWidth || !element.clientHeight) return
      if (instance.current) { instance.current.resize(); return }
      const chart = init(element, undefined, { renderer: 'canvas' })
      instance.current = chart
      chart.setOption(buildOption(latest.current.model, latest.current.comparison, latest.current.selection), { notMerge: true })
      let start: { index: number; x: number; y: number } | null = null
      let dragged = false
      const categoryAt = (x: number, y: number) => {
        const position = chart.convertFromPixel({ gridIndex: 0 }, [x, y])
        const value = Array.isArray(position) ? position[0] : position
        return Math.max(0, Math.min(latest.current.model.categories.length - 1, Math.round(Number(value))))
      }
      chart.on('click', (params) => {
        if (dragged || params.componentType !== 'series' || typeof params.dataIndex !== 'number') return
        latest.current.onSelect?.({ from: params.dataIndex, to: params.dataIndex, seriesIndex: params.seriesIndex })
      })
      chart.getZr().on('mousedown', (event) => {
        dragged = false
        if (!chart.containPixel({ gridIndex: 0 }, [event.offsetX, event.offsetY])) return
        start = { index: categoryAt(event.offsetX, event.offsetY), x: event.offsetX, y: event.offsetY }
      })
      chart.getZr().on('mouseup', (event) => {
        if (!start) return
        dragged = Math.abs(event.offsetX - start.x) > 8
        if (dragged) latest.current.onSelect?.({ from: start.index, to: categoryAt(event.offsetX, event.offsetY) })
        start = null
      })
      chart.getZr().on('globalout', () => { start = null })
    }
    const observer = new ResizeObserver(mountOrResize)
    observer.observe(element)
    mountOrResize()
    return () => {
      observer.disconnect()
      instance.current?.dispose()
      instance.current = null
    }
  }, [])

  useEffect(() => {
    instance.current?.setOption(buildOption(model, comparison, selection), { notMerge: true })
  }, [model, comparison, selection])

  const description = `${model.title}，横轴为${model.xLabel}，纵轴为${model.yLabel}，共 ${model.categories.length} 个位置。`
  return <div className="dianzhi-chart-plot" ref={container} role="group" aria-roledescription="可选择的图表" aria-label={description}
    tabIndex={onSelect ? 0 : undefined} onKeyDown={(event) => {
      if (!onSelect) return
      if (event.key === 'Escape') { onSelect(null); event.preventDefault(); return }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const current = selection?.to ?? -1
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? model.categories.length - 1
        : Math.max(0, Math.min(model.categories.length - 1, current + (event.key === 'ArrowRight' ? 1 : -1)))
      onSelect({ from: event.shiftKey && selection ? selection.from : next, to: next })
    }} />
}
