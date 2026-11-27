import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Check, CircleAlert, LoaderCircle } from 'lucide-react'
import { init, use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsOption } from 'echarts'
import { Button } from '@/components/ui/button'
import { currentStart, demoProduct, displayDate, periodEnd, periodStart, type DailySale, type SalesOverview } from '@/lib/diagnosis'

use([LineChart, GridComponent, MarkLineComponent, TooltipComponent, CanvasRenderer])

const numberFormat = new Intl.NumberFormat('zh-CN')
const percentFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

function ChangeBadge({ change }: { change: number | null }) {
  if (change === null) return null
  return <span className="change-badge" aria-label={`较前 7 日${change === 0 ? '持平' : `${change > 0 ? '上升' : '下降'} ${percentFormat.format(Math.abs(change))}%`}`}>
    {change < 0 && <ArrowDown size={13} aria-hidden="true" />}
    {change > 0 && <ArrowUp size={13} aria-hidden="true" />}
    {percentFormat.format(Math.abs(change))}%
  </span>
}

type SalesOverviewProps = {
  data: SalesOverview | null
  loading: boolean
  error: string | null
  onRetry: () => void
  compact?: boolean
}

export function SalesPanel({ data, loading, error, onRetry, compact = false }: SalesOverviewProps) {
  const hasPoints = data?.days.some((day) => day.units !== null) ?? false
  return <section className={`sales-panel${compact ? ' sales-panel-compact' : ''}`} aria-label="销量概览">
    {!compact && <h2>销量概览</h2>}
    {loading && <div className="sales-loading" role="status">
      <span className="sr-only">正在加载销量</span><i /><i /><i />
    </div>}
    {error && <div className="panel-notice" role="alert">
      <p><CircleAlert size={15} aria-hidden="true" />销量加载失败</p>
      <Button variant="outline" size="sm" onClick={onRetry}>重新加载</Button>
    </div>}
    {!loading && !error && <div className="sales-body">
      <div className="sales-summary">
        <p className="sales-period">{compact ? '近 7 日销量' : `${demoProduct} · ${displayDate(currentStart)}–${displayDate(periodEnd)}`}</p>
        <div className="metric-row">
          <div className="sale-count">
            <strong>{data?.current == null ? '—' : numberFormat.format(data.current)}</strong>
            {data?.current != null && <span>杯</span>}
          </div>
          <ChangeBadge change={data?.change ?? null} />
        </div>
        <p className="previous-period">{data?.previous == null ? '前 7 日数据不完整' : `前 7 日 ${numberFormat.format(data.previous)} 杯`}</p>
      </div>
      <div className="sales-plot">
        {!compact && <h3>每日销量（杯）</h3>}
        {data && hasPoints
          ? <SalesTrend days={data.days} compact={compact} />
          : <div className="empty-chart">暂无销量数据</div>}
      </div>
    </div>}
  </section>
}

function SalesTrend({ days, compact }: { days: DailySale[]; compact: boolean }) {
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = container.current
    if (!node) return

    let chart: ReturnType<typeof init> | null = null
    const renderChart = () => {
      if (!node.clientWidth || !node.clientHeight) return
      if (chart) {
        chart.resize()
        return
      }
      chart = init(node)
      const blue = getComputedStyle(node).getPropertyValue('--send-blue').trim()
      chart.setOption(salesOptions(days, compact, blue))
    }
    const observer = new ResizeObserver(renderChart)
    observer.observe(node)
    renderChart()
    return () => {
      observer.disconnect()
      chart?.dispose()
    }
  }, [days, compact])

  return <div className="sales-chart" ref={container} role="img" aria-label={`${demoProduct} ${displayDate(periodStart)} 至 ${displayDate(periodEnd)}每日销量曲线`} />
}

function salesOptions(days: DailySale[], compact: boolean, blue: string): EChartsOption {
  return {
    animation: false,
    grid: compact ? { left: 3, right: 3, top: 8, bottom: 8 } : { left: 27, right: 8, top: 11, bottom: 25 },
    xAxis: {
      type: 'category', data: days.map((day) => day.date), boundaryGap: false, show: !compact,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: {
        color: '#666', fontSize: 11, showMinLabel: true, showMaxLabel: true,
        interval: (_index, value) => [periodStart, currentStart, periodEnd].includes(value),
        formatter: displayDate,
      },
    },
    yAxis: {
      type: 'value', min: 0, splitNumber: 3, show: !compact,
      axisLabel: { color: '#666', fontSize: 11 },
      splitLine: { lineStyle: { color: '#ededed' } },
    },
    tooltip: compact ? { show: false } : {
      trigger: 'axis', renderMode: 'richText', confine: true, borderColor: '#e5e5e5', backgroundColor: '#fff',
      textStyle: { color: '#171717', fontSize: 12 },
      formatter: (points) => {
        const point = Array.isArray(points) ? points[0] : points
        const day = days[point?.dataIndex]
        return day ? `${displayDate(day.date)} · ${day.units === null ? '暂无销售记录' : `${day.units} 杯`}` : ''
      },
    },
    series: [
      {
        type: 'line', name: '前 7 日', showSymbol: false, silent: compact,
        lineStyle: { color: '#858585', width: 1.5 }, itemStyle: { color: '#858585' },
        data: days.map((day) => day.date <= currentStart ? day.units : null),
        markLine: compact ? undefined : {
          silent: true, symbol: 'none', label: { show: false },
          lineStyle: { color: '#bfbfbf', type: 'dashed' }, data: [{ xAxis: currentStart }],
        },
      },
      {
        type: 'line', name: '本期', silent: compact, symbol: 'circle',
        symbolSize: (_value, { dataIndex }) => dataIndex === 7 || dataIndex === days.length - 1 ? 6 : 0,
        lineStyle: { color: blue, width: 2 }, itemStyle: { color: blue },
        data: days.map((day) => day.date >= currentStart ? day.units : null),
      },
    ],
  }
}

export type StockoutProps = {
  enabled: boolean | null
  updating: boolean
  disabled: boolean
  error: string | null
  onChange: () => void
  onRetry: () => void
  readFailed: boolean
  compact?: boolean
}

export function StockoutPanel({ enabled, updating, disabled, error, onChange, onRetry, readFailed, compact = false }: StockoutProps) {
  return <section className={`stockout-panel${compact ? ' stockout-panel-compact' : ''}`} aria-label="补充库存记录">
    {!compact && <><h2>补充库存记录</h2><p className="stockout-description">为本期每天补记 3 小时缺货，<br />再请助手重新判断。</p></>}
    <Button
      type="button" variant={compact ? 'ghost' : 'outline'} size="sm" className="stockout-action"
      disabled={disabled || updating || enabled === null} onClick={onChange}
    >
      {updating ? '正在更新…' : enabled ? '撤销修正' : compact ? '补充库存记录' : '补充记录'}
      {updating ? <LoaderCircle className="spinner" size={14} aria-hidden="true" /> : <ArrowRight size={15} aria-hidden="true" />}
    </Button>
    {error && <div className="stockout-message" role="alert">
      <CircleAlert size={15} aria-hidden="true" />
      <span>{error}</span>
      {readFailed && <button type="button" className="text-action" onClick={onRetry}>重试</button>}
    </div>}
    {enabled && !error && <div className="stockout-message" role="status"><Check size={15} aria-hidden="true" />已补记本期缺货，可在原对话中复判。</div>}
  </section>
}
