import { useId, useState } from 'react'
import { Check, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, SlidersHorizontal } from 'lucide-react'
import type { ToolCall } from '@/lib/conversation'
import { displayDate } from '@/lib/diagnosis'

const toolNames: Record<string, string> = {
  calculate: '本地计算命令',
  compare_periods: '周期对比',
  query_sales: '销售明细',
  query_promotion: '促销记录',
  query_inventory: '库存记录',
  query_context: '天气与事件',
}

type Row = [label: string, value: string]

export function ToolCallList({ calls }: { calls: ToolCall[] }) {
  const [showAll, setShowAll] = useState(false)
  const cardsID = useId()

  return <section className="tool-group" aria-label="工具调用">
    <div className="tool-group-heading">
      <h3>工具调用</h3>
      {calls.length > 1 && <button type="button" className="text-action" aria-expanded={showAll} aria-controls={cardsID} onClick={() => setShowAll(!showAll)}>
        {showAll ? '收起其他调用' : `查看全部 ${calls.length} 项`}
        {showAll ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      </button>}
    </div>
    <button type="button" className="tool-mobile-toggle" aria-expanded={showAll} aria-controls={cardsID} onClick={() => setShowAll(!showAll)}>
      <SlidersHorizontal size={15} aria-hidden="true" />
      {showAll ? '收起工具调用' : `查看 ${calls.length} 项工具调用`}
      <ChevronDown size={15} className="tool-chevron" aria-hidden="true" />
    </button>
    <div id={cardsID} className="tool-cards" data-expanded={showAll}>
      {calls.map((call, index) => (showAll || index === 0) && <ToolCard key={call.call_id} call={call} featured={index === 0} />)}
    </div>
  </section>
}

function ToolCard({ call, featured }: { call: ToolCall; featured: boolean }) {
  const loading = call.result === undefined
  const failed = call.ok === false
  const input = summarizeInput(call.input)
  const output = summarizeOutput(call.tool, call.result)

  return <details className="tool-card" open={featured || undefined}>
    <summary>
      <SlidersHorizontal size={15} aria-hidden="true" />
      <span className="tool-name">{toolNames[call.tool] ?? call.tool}</span>
      <span className="tool-status" data-failed={failed}>
        {loading ? <LoaderCircle size={13} className="spinner" aria-hidden="true" />
          : failed ? <CircleAlert size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
        <span className={loading || failed ? undefined : 'sr-only'}>{loading ? '查询中' : failed ? '查询失败' : '已返回'}</span>
      </span>
      <ChevronDown size={15} className="tool-chevron" aria-hidden="true" />
    </summary>
    <div className="tool-body">
      <div className="tool-columns">
        <div className="tool-column">
          <h4>调用参数</h4>
          {input.length ? <ToolRows rows={input} /> : <p className="tool-placeholder">{call.input == null ? '未提供参数' : '可查看下方原始数据'}</p>}
        </div>
        <div className="tool-column">
          <h4>返回结果</h4>
          {output.length ? <ToolRows rows={output} /> : <p className="tool-placeholder">{loading ? '正在等待工具结果…' : '可查看下方原始数据'}</p>}
        </div>
      </div>
      <details className="tool-source">
        <summary>查看原始 JSON <ChevronDown size={13} className="tool-chevron" aria-hidden="true" /></summary>
        <pre tabIndex={0}>{JSON.stringify({ input: call.input, result: call.result }, null, 2)}</pre>
      </details>
    </div>
  </details>
}

function ToolRows({ rows }: { rows: Row[] }) {
  return <dl className="tool-values">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function summarizeInput(value: unknown): Row[] {
  const input = record(value)
  const rows: Row[] = []
  if (typeof input.operation === 'string' && typeof input.left === 'number' && typeof input.right === 'number') {
    return [['命令', `calculate ${input.operation} ${input.left} ${input.right}`]]
  }
  if (typeof input.product === 'string') rows.push(['商品', input.product])
  if (typeof input.scenario_id === 'string') rows.push(['场景', input.scenario_id])
  addDates(rows, '前期', input.baseline_start, input.baseline_end)
  addDates(rows, '本期', input.current_start, input.current_end)
  addDates(rows, '日期', input.start_date, input.end_date)
  return rows
}

function addDates(rows: Row[], label: string, start: unknown, end: unknown) {
  if (typeof start === 'string' && typeof end === 'string') rows.push([label, `${displayDate(start)}–${displayDate(end)}`])
}

function summarizeOutput(tool: string, value: unknown): Row[] {
  const output = record(value)
  if (typeof output.error === 'string') return [['错误', output.error]]
  if (tool === 'calculate' && typeof output.value === 'number') return [['结果', String(output.value)]]
  if (tool === 'compare_periods') {
    const rows: Row[] = []
    const previous = record(output.baseline).units
    const current = record(output.current).units
    if (typeof previous === 'number') rows.push(['前期', `${previous} 杯`])
    if (typeof current === 'number') rows.push(['本期', `${current} 杯`])
    if (output.enough_data === true && typeof output.unit_change_percent === 'number') {
      rows.push(['变化率', `${output.unit_change_percent > 0 ? '+' : ''}${output.unit_change_percent.toFixed(1)}%`])
    } else if (output.enough_data === false) {
      rows.push(['变化率', '对比数据不足'])
    }
    return rows
  }
  if (!Array.isArray(value)) return []

  const rows: Row[] = [['记录', `${value.length} 条`]]
  const field = tool === 'query_inventory' ? 'stockout_hours' : tool === 'query_sales' ? 'units' : null
  if (field && value.length) {
    const amounts = value.map((entry) => record(entry)[field])
    if (amounts.every((amount): amount is number => typeof amount === 'number' && Number.isFinite(amount))) {
      const sum = amounts.reduce((total, amount) => total + amount, 0)
      rows.push(field === 'stockout_hours' ? ['合计缺货', `${sum} 小时`] : ['记录销量', `${sum} 杯`])
    }
  }
  return rows
}
