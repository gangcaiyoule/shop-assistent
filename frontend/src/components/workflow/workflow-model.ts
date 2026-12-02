import type { ToolCall } from '@/lib/conversation'
import { sourceLabels } from '../../../../desktop/research-sources'

export type WorkflowState = 'running' | 'completed' | 'failed' | 'partial' | 'unfinished' | 'cancelled'
export type WorkflowNode = {
  id: string
  kind: 'question' | 'channel' | 'call'
  title: string
  description: string
  state: WorkflowState
  channel?: string
  call?: ToolCall
  result?: unknown
  items: Record<string, unknown>[]
  warnings: string[]
  position: { x: number; y: number }
}
export type WorkflowEdge = { id: string; source: string; target: string; relation: 'channel' | 'lookup' }
export type Workflow = { nodes: WorkflowNode[]; edges: WorkflowEdge[]; callCount: number; channelCount: number; completed: number }

export const stateLabels: Record<WorkflowState, string> = {
  running: '进行中', completed: '已完成', failed: '失败', partial: '部分完成', unfinished: '未完成', cancelled: '已停止',
}
const dataTools: Record<string, string> = {
  describe_workbook: '查看工作簿', read_range: '读取原表', query_table: '查询经营数据', compare_periods: '对比周期', create_chart: '生成图表', calculate: '本地计算',
}
const actions: Record<string, string> = { sources: '查看渠道状态', search: '搜索资料', read: '阅读详情', comments: '读取评论样本', subtitle: '读取视频字幕' }
export const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown) => typeof value === 'string' ? value : ''

/** Older SDK records may contain JSON text or MCP content blocks instead of an object. */
export function workflowResult(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') { try { return object(JSON.parse(value)) } catch { return {} } }
  if (Array.isArray(value)) {
    for (const block of value) { const parsed = workflowResult(object(block).text); if (Object.keys(parsed).length) return parsed }
    return {}
  }
  const result = object(value)
  return Array.isArray(result.content) ? workflowResult(result.content) : result
}

export function isWorkflowCall(call: ToolCall) {
  return call.tool === 'research' || call.tool === 'WebSearch' || call.tool === 'WebFetch' || call.tool in dataTools
}

export function workflowLabel(source: string) {
  return sourceLabels[source as keyof typeof sourceLabels] ?? ({ data: '门店数据', web: '公开网页', channels: '渠道状态', research: '渠道调研' }[source]) ?? source
}

function stateOf(call: ToolCall, result: Record<string, unknown>, pending: boolean): WorkflowState {
  if (object(result.error).code === 'CANCELLED' || result.error === '调用已中断。') return 'cancelled'
  if (call.ok === false || result.status === 'failed' || result.error) return 'failed'
  if (call.result === undefined) return pending ? 'running' : 'unfinished'
  return result.status === 'partial' ? 'partial' : 'completed'
}
function aggregate(nodes: WorkflowNode[]): WorkflowState {
  if (nodes.some(n => n.state === 'running')) return 'running'
  if (nodes.every(n => n.state === 'completed')) return 'completed'
  if (nodes.every(n => n.state === 'failed')) return 'failed'
  if (nodes.every(n => n.state === 'unfinished')) return 'unfinished'
  if (nodes.every(n => n.state === 'cancelled')) return 'cancelled'
  return 'partial'
}

/** Deterministic projection of saved calls; edges describe provenance, never inferred causality. */
export function buildWorkflow(calls: ToolCall[], pending = false, question = ''): Workflow {
  const nodes: WorkflowNode[] = []
  const edges: WorkflowEdge[] = []
  const channels = new Map<string, WorkflowNode[]>()
  const producers = new Map<string, string>()
  const depths = new Map<string, number>()
  const addEdge = (source: string, target: string, relation: WorkflowEdge['relation']) => edges.push({ id: `${source}>${target}`, source, target, relation })
  let callCount = 0
  let completed = 0
  for (const call of calls.filter(isWorkflowCall)) {
    callCount++
    const input = object(call.input)
    const result = workflowResult(call.result)
    const wholeState = stateOf(call, result, pending)
    if (wholeState === 'completed') completed++
    const sourceResults = Array.isArray(result.sourceResults) ? result.sourceResults.map(object) : []
    const sources = call.tool === 'research'
      ? [...new Set([...(Array.isArray(input.sources) ? input.sources.filter((s): s is string => typeof s === 'string') : []), ...sourceResults.map(s => text(s.source)).filter(Boolean)])]
      : [call.tool in dataTools ? 'data' : 'web']
    if (!sources.length) sources.push(input.action === 'sources' ? 'channels' : 'research')
    for (const source of sources) {
      const scoped = sourceResults.find(s => s.source === source)
      const ownResult = scoped ?? result
      const state = scoped ? stateOf({ ...call, ok: scoped.status !== 'failed' }, scoped, pending) : wholeState
      const id = `call:${call.call_id}:${source}`
      const parent = producers.get(`${source}:${text(input.target) || text(input.url)}`)
      const depth = parent ? (depths.get(parent) ?? 0) + 1 : 0
      depths.set(id, depth)
      const items = Array.isArray(ownResult.items) ? ownResult.items.map(object) : []
      const node: WorkflowNode = {
        id, kind: 'call', channel: source, call, result: ownResult, state, items,
        title: call.tool === 'research' ? actions[text(input.action)] ?? '渠道调研' : dataTools[call.tool] ?? (call.tool === 'WebSearch' ? '联网搜索' : '读取网页'),
        description: text(input.query) || text(input.description) || text(input.title) || text(input.url) || (text(input.action) === 'sources' ? '查看已知能力与连接状态' : text(input.target) ? '读取指定来源资料' : '核对当前经营资料'),
        warnings: Array.isArray(ownResult.warnings) ? ownResult.warnings.filter((w): w is string => typeof w === 'string') : [],
        position: { x: 640 + depth * 310, y: 0 },
      }
      const bucket = channels.get(source) ?? []
      bucket.push(node); channels.set(source, bucket)
      addEdge(parent ?? `channel:${source}`, id, parent ? 'lookup' : 'channel')
      // Register only past results, scoped to a channel. Never link to a future or different-channel call.
      for (const item of items) for (const key of [text(item.refId), text(item.url)]) if (key) producers.set(`${source}:${key}`, id)
    }
  }
  let top = 0
  for (const [channel, children] of channels) {
    const columnRows = new Map<number, number>()
    let rows = 1
    for (const child of children) {
      const depth = depths.get(child.id) ?? 0
      const row = columnRows.get(depth) ?? 0
      columnRows.set(depth, row + 1)
      child.position.y = top + row * 174
      rows = Math.max(rows, row + 1)
    }
    nodes.push({ id: `channel:${channel}`, kind: 'channel', title: workflowLabel(channel), description: `${children.length} 次操作 · ${children.reduce((n, c) => n + c.items.length, 0)} 条返回资料`,
      channel, state: aggregate(children), items: [], warnings: [], position: { x: 320, y: top } }, ...children)
    addEdge('question', `channel:${channel}`, 'channel')
    top += rows * 174 + 35
  }
  if (nodes.length) nodes.unshift({ id: 'question', kind: 'question', title: '经营问题', description: question || '本轮调研与数据查询',
    state: pending ? 'running' : aggregate(nodes.filter(n => n.kind === 'call')), items: [], warnings: [], position: { x: 0, y: Math.max(0, (top - 200) / 2) } })
  return { nodes, edges, callCount, channelCount: channels.size, completed }
}
