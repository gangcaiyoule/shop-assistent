import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow,
  useNodesState, useReactFlow, useNodesInitialized, useStore, type Node, type NodeProps, type Edge,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { CheckCircle2, CircleAlert, Clock3, ExternalLink, FileSearch, Grid2X2, LoaderCircle, MessageCircle, Telescope, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type { ToolCall } from '@/lib/conversation'
import { buildWorkflow, object, stateLabels, workflowLabel, type WorkflowNode, type WorkflowState } from './workflow-model'
import './workflow.css'

type FlowNode = Node<{ item: WorkflowNode }, 'workflow'>
const stateIcons = { running: LoaderCircle, completed: CheckCircle2, failed: CircleAlert, partial: CircleAlert, unfinished: Clock3, cancelled: Clock3 }
function State({ state }: { state: WorkflowState }) {
  const Icon = stateIcons[state]
  return <span className="workflow-state" data-state={state}><Icon aria-hidden="true" />{stateLabels[state]}</span>
}
function WorkflowCard({ data, selected }: NodeProps<FlowNode>) {
  const n = data.item
  const Icon = n.kind === 'question' ? MessageCircle : n.kind === 'channel' ? n.channel === 'data' ? Grid2X2 : Telescope : FileSearch
  return <div className="workflow-node" data-state={n.state} data-selected={selected}>
    {n.kind !== 'question' && <Handle type="target" position={Position.Left} isConnectable={false} />}
    <div className="workflow-node-heading"><span className="workflow-node-icon"><Icon aria-hidden="true" /></span><strong>{n.title}</strong></div>
    <p>{n.description}</p>
    <div className="workflow-node-footer"><State state={n.state} />{n.kind === 'call' && <span>{n.items.length ? `${n.items.length} 条资料` : n.call?.elapsedSeconds !== undefined ? `${Math.floor(n.call.elapsedSeconds)} 秒` : '查看记录'}</span>}</div>
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </div>
}
const nodeTypes = { workflow: WorkflowCard }

function FitPanel() {
  const { fitView } = useReactFlow()
  const initialized = useNodesInitialized()
  const width = useStore(state => state.width)
  const height = useStore(state => state.height)
  // A detail panel changes the available viewport; result updates alone do not recenter it.
  const previous = useRef('')
  useEffect(() => {
    const size = `${width}:${height}`
    if (!initialized || !width || !height || previous.current === size) return
    const frame = requestAnimationFrame(() => {
      previous.current = size
      void fitView({ padding: 0.18, maxZoom: 1 })
    })
    return () => cancelAnimationFrame(frame)
  }, [width, height, initialized, fitView])
  return null
}

export default function WorkflowCanvas({ calls, pending, question, onOpenResearch }: {
  calls: ToolCall[]; pending: boolean; question?: string; onOpenResearch?: (refId: string) => Promise<void>
}) {
  const graph = useMemo(() => buildWorkflow(calls, pending, question), [calls, pending, question])
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = graph.nodes.find(n => n.id === selectedId)
  // Positions are assigned once per node. Streaming results must not undo a user's pan or drag.
  useEffect(() => {
    setNodes(previous => {
      const old = new Map(previous.map(n => [n.id, n]))
      const occupied = previous.filter(n => graph.nodes.some(item => item.id === n.id)).map(n => n.position)
      return graph.nodes.map(item => {
        const position = { ...(old.get(item.id)?.position ?? item.position) }
        if (!old.has(item.id)) {
          while (occupied.some(p => Math.abs(p.x - position.x) < 280 && Math.abs(p.y - position.y) < 165)) position.y += 174
          occupied.push(position)
        }
        return { id: item.id, type: 'workflow', position, data: { item }, selected: item.id === selectedId,
          ariaLabel: `${item.title}：${stateLabels[item.state]}，${item.description}` }
      })
    })
  }, [graph, selectedId, setNodes])
  const edges: Edge[] = graph.edges.map(e => {
    const running = graph.nodes.find(n => n.id === e.target)?.state === 'running'
    return { ...e, type: 'default', animated: running, className: running ? 'workflow-edge-running' : 'workflow-edge',
      markerEnd: { type: MarkerType.ArrowClosed }, label: e.relation === 'lookup' ? '读取来源' : undefined }
  })
  const running = graph.nodes.filter(n => n.kind === 'call' && n.state === 'running')
  return <div className="workflow-workspace">
    <div className="workflow-status-bar" role="status" aria-live="polite"><span>{running.length ? `正在${running[0].title} · ${workflowLabel(running[0].channel ?? '')}` : pending ? '正在整理结果' : '本轮操作已结束'}</span>
      <span>{graph.channelCount} 个资料渠道 · {graph.callCount} 次操作 · {graph.completed} 次成功</span></div>
    <div className="workflow-content">
      <div className="workflow-canvas" role="region" aria-label="调研流程画布">
        <ReactFlow nodes={nodes} edges={edges} onNodesChange={changes => {
          onNodesChange(changes)
          const selection = changes.find(change => change.type === 'select' && change.selected)
          if (selection?.type === 'select') setSelectedId(selection.id)
        }} nodeTypes={nodeTypes}
          onNodeClick={(_, node) => setSelectedId(node.id)} nodesConnectable={false} fitView fitViewOptions={{ padding: 0.18, maxZoom: 1 }}
          minZoom={0.15} maxZoom={1.6} proOptions={{ hideAttribution: true }}
          ariaLabelConfig={{ 'controls.zoomIn.ariaLabel': '放大流程图', 'controls.zoomOut.ariaLabel': '缩小流程图', 'controls.fitView.ariaLabel': '适应画布' }}>
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
          <FitPanel />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={node => object(node.data.item).state === 'running' ? 'var(--brand-accent)' : 'var(--muted-foreground)'} />
        </ReactFlow>
      </div>
      {selected && <WorkflowDetail key={selected.id} node={selected} related={graph.nodes.filter(n => n.kind === 'call' && n.channel === selected.channel)}
        onSelect={setSelectedId} onClose={() => setSelectedId(null)} onOpenResearch={onOpenResearch} />}
    </div>
    <div className="workflow-bottom"><span>点击节点查看记录 · 拖动画布平移 · 使用缩放按钮查看全貌</span><span>仅展示实际工具调用</span></div>
  </div>
}

function WorkflowDetail({ node, related, onSelect, onClose, onOpenResearch }: {
  node: WorkflowNode; related: WorkflowNode[]; onSelect: (id: string) => void; onClose: () => void; onOpenResearch?: (refId: string) => Promise<void>
}) {
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const resultError = object(object(node.result).error)
  async function open(ref: string) {
    if (!onOpenResearch || opening) return
    setError(null); setOpening(ref)
    try { await onOpenResearch(ref) } catch (e) { setError(e instanceof Error ? e.message : '无法打开资料，请重新查询。') } finally { setOpening(null) }
  }
  return <aside className="workflow-detail" aria-label="节点详情">
    <div className="workflow-detail-heading"><div><h3>{node.title}</h3><State state={node.state} /></div><Button variant="ghost" size="icon-sm" aria-label="关闭节点详情" onClick={onClose}><X /></Button></div>
    <div className="workflow-detail-body">
      <section><h4>{node.kind === 'question' ? '本次问题' : '操作说明'}</h4><p>{node.description}</p></section>
      {node.kind === 'channel' && <section><h4>执行记录</h4><div className="workflow-related">{related.map(n => <Button variant="ghost" key={n.id} onClick={() => onSelect(n.id)}><span>{n.title}</span><State state={n.state} /></Button>)}</div></section>}
      {!!resultError.message && <Alert variant="destructive"><CircleAlert /><AlertTitle>查询未完成</AlertTitle><AlertDescription>{String(resultError.message)}{resultError.userAction ? <p>{String(resultError.userAction)}</p> : null}</AlertDescription></Alert>}
      {error && <Alert variant="destructive"><AlertTitle>无法打开来源</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {node.kind === 'call' && <section><h4>返回资料 <Badge variant="secondary">{node.items.length}</Badge></h4>
        {node.items.length ? <div className="workflow-sources">{node.items.map((item, index) => <div className="workflow-source" key={`${item.refId}:${index}`}>
          <strong>{String(item.title || item.text || `资料 ${index + 1}`).slice(0, 180)}</strong>
          {typeof item.title === 'string' && typeof item.text === 'string' && <p>{item.text.slice(0, 500)}</p>}
          {!!object(item.price).text && <p>页面展示价：{String(object(item.price).text)}{object(item.price).conditions ? ` · ${String(object(item.price).conditions)}` : ''}</p>}
          {typeof item.url === 'string' && <p className="workflow-source-url">{item.url}</p>}
          {onOpenResearch && typeof item.refId === 'string' && <Button variant="outline" size="sm" disabled={opening !== null} onClick={() => void open(String(item.refId))}><ExternalLink data-icon="inline-start" />{opening === item.refId ? '正在打开' : '打开来源'}</Button>}
        </div>)}</div> : <p className="workflow-muted">{node.state === 'running' ? '等待工具返回资料。' : '此操作未返回渠道资料条目，可查看下方完整结果。'}</p>}
      </section>}
      {node.warnings.length > 0 && <section><h4>样本范围与局限</h4><ul>{node.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></section>}
      {node.call && <><details open><summary>调用参数</summary><pre>{JSON.stringify(node.call.input, null, 2)}</pre></details><details><summary>完整返回</summary><pre>{node.result === undefined ? node.state === 'running' ? '正在等待结果…' : '没有收到结果，操作已结束。' : JSON.stringify(node.result, null, 2)}</pre></details></>}
    </div>
  </aside>
}
