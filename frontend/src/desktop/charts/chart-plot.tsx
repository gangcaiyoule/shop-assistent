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

use([BarChart, LineChart, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])

type PlotOption = ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption | TooltipComponentOption>

const fontFamily = 'Geist, Inter, system-ui, "Segoe UI", "Microsoft YaHei", sans-serif'
const axisInk = '#5f6878'

function buildOption(model: ChartModel, comparison?: ChartComparison): PlotOption {
  const { categories, dateAxis, series, type, unit } = model
  const current = comparison?.current
  const shadeCurrent = type === 'line' && dateAxis && current
    && categories.includes(current.from) && categories.includes(current.to)

  const chartSeries = series.map(({ name, values, color }, index): LineSeriesOption | BarSeriesOption => {
    if (type === 'bar') {
      return {
        type,
        name,
        data: values,
        barMaxWidth: 40,
        itemStyle: { color, borderRadius: [3, 3, 0, 0] },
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

export function ChartPlot({ model, comparison }: { model: ChartModel; comparison?: ChartComparison }) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<EChartsType | null>(null)

  useEffect(() => {
    if (!container.current) return
    const chart = init(container.current, undefined, { renderer: 'canvas' })
    instance.current = chart
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(container.current)
    return () => {
      observer.disconnect()
      chart.dispose()
      instance.current = null
    }
  }, [])

  useEffect(() => {
    instance.current?.setOption(buildOption(model, comparison), { notMerge: true })
  }, [model, comparison])

  const description = `${model.title}，横轴为${model.xLabel}，纵轴为${model.yLabel}，共 ${model.categories.length} 个位置。`
  return <div className="dianzhi-chart-plot" ref={container} role="img" aria-label={description} />
}
