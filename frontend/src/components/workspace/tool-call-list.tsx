import { useId, useState } from 'react'
import { Check, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, SlidersHorizontal } from 'lucide-react'
import type { ToolCall } from '@/lib/conversation'

const toolNames: Record<string, string> = {
  calculate: '本地计算命令',
  describe_workbook: '查看工作簿',
  read_range: '读取原表选区',
  query_table: '查询和汇总',
  compare_periods: '周期对比',
  create_chart: '生成图表',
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
  const input = summarizeInput(call.tool, call.input)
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

function summarizeInput(tool: string, value: unknown): Row[] {
  const input = record(value)
  if (tool === 'calculate' && typeof input.operation === 'string' && typeof input.left === 'number' && typeof input.right === 'number') {
    return [['命令', `calculate ${input.operation} ${input.left} ${input.right}`]]
  }
  if (typeof input.range === 'string') return [['范围', input.range]]
  if (tool === 'compare_periods') return periodRows(input)
  if (tool === 'create_chart' && typeof input.title === 'string') return [['标题', input.title]]
  return []
}

function periodRows(input: Record<string, unknown>): Row[] {
  const rows: Row[] = []
  for (const [key, name] of [['baseline', '前期'], ['current', '本期']]) {
    const period = record(input[key])
    if (typeof period.from === 'string' && typeof period.to === 'string') rows.push([name, `${period.from} 至 ${period.to}`])
  }
  return rows
}

function summarizeOutput(tool: string, value: unknown): Row[] {
  const output = record(value)
  if (typeof output.error === 'string') return [['错误', output.error]]
  if (tool === 'calculate' && typeof output.value === 'number') return [['结果', String(output.value)]]
  if (tool === 'describe_workbook' && typeof output.fileName === 'string') return [['文件', output.fileName]]
  if (tool === 'compare_periods') {
    const comparison = record(output.comparison)
    const rows: Row[] = []
    const unit = typeof comparison.unit === 'string' ? ` ${comparison.unit}` : ''
    const baseline = record(comparison.baseline)
    const current = record(comparison.current)
    if (typeof baseline.total === 'number') rows.push(['前期合计', `${baseline.total}${unit}`])
    if (typeof current.total === 'number') rows.push(['本期合计', `${current.total}${unit}`])
    if (typeof comparison.percentChange === 'number') rows.push(['变化', `${comparison.percentChange.toFixed(1)}%`])
    if (comparison.percentChange === null) rows.push(['变化率', '数据不足或基期为零'])
    return rows
  }
  if (tool === 'create_chart' && typeof output.title === 'string') return [['图表', output.title]]
  if (typeof output.rowCount === 'number') return [['结果', `${output.rowCount} 行`]]
  return Array.isArray(value) ? [['记录', `${value.length} 条`]] : []
}
