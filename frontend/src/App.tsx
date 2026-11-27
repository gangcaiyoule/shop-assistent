import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import * as echarts from 'echarts'
import { ArrowRight, BarChart3, Check, ChevronDown, CircleHelp, Database, LoaderCircle, RefreshCw, Send, Sparkles, Wrench } from 'lucide-react'
import { Message, MessageContent, MessageAvatar } from '@/components/ui/message'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { InputGroup, InputGroupTextarea, InputGroupAddon, InputGroupButton } from '@/components/ui/input-group'

type Scenario = { id: string; name: string; description: string }
type Sale = { date: string; time_slot: string; units: number; orders: number; revenue: number }
type ToolCall = { tool: string; input: unknown; result?: unknown; ok?: boolean }
type ChatMessage = { id: number; role: 'user' | 'assistant'; text: string; tools?: ToolCall[]; error?: string; pending?: boolean }
type StreamEvent = { type: string; text?: string; tool?: string; input?: unknown; result?: unknown; ok?: boolean; message?: string }

const initialQuestion = '冰拿铁最近销量下降了，帮我看看可能是什么原因？'
const range = { start_date: '2026-11-13', end_date: '2026-11-26', product: '冰拿铁' }
const toolNames: Record<string, string> = {
  compare_periods: '周期对比', query_sales: '销售明细', query_promotion: '促销记录',
  query_inventory: '库存记录', query_context: '天气与事件',
}

async function readJSON<T>(response: Response): Promise<T> {
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`)
  return data as T
}

function SalesChart({ sales }: { sales: Sale[] }) {
  const container = useRef<HTMLDivElement>(null)
  const grouped = useMemo(() => {
    const byDate = new Map<string, { morning: number; afternoon: number }>()
    for (const item of sales) {
      const day = byDate.get(item.date) ?? { morning: 0, afternoon: 0 }
      if (item.time_slot === '上午') day.morning += item.units
      else day.afternoon += item.units
      byDate.set(item.date, day)
    }
    return [...byDate.entries()]
  }, [sales])
  useEffect(() => {
    if (!container.current) return
    const chart = echarts.init(container.current)
    chart.setOption({
      animationDuration: 500,
      grid: { top: 22, bottom: 28, left: 30, right: 12 },
      tooltip: { trigger: 'axis', backgroundColor: '#1b2833', borderWidth: 0, textStyle: { color: '#fff' } },
      legend: { top: 0, right: 8, itemWidth: 10, itemHeight: 10, textStyle: { color: '#66788a', fontSize: 11 } },
      xAxis: { type: 'category', boundaryGap: false, data: grouped.map(([date]) => date.slice(5)), axisLine: { lineStyle: { color: '#e5e9ed' } }, axisTick: { show: false }, axisLabel: { color: '#8a98a5', fontSize: 10, interval: 1 } },
      yAxis: { type: 'value', min: 0, splitLine: { lineStyle: { color: '#edf0f2' } }, axisLabel: { color: '#8a98a5', fontSize: 10 } },
      series: [
        { name: '上午', type: 'line', smooth: .3, showSymbol: false, lineStyle: { width: 2 }, itemStyle: { color: '#94a3b8' }, data: grouped.map(([, d]) => d.morning) },
        { name: '下午', type: 'line', smooth: .3, showSymbol: false, lineStyle: { width: 3 }, areaStyle: { color: 'rgba(225,112,71,.10)' }, itemStyle: { color: '#df7654' }, data: grouped.map(([, d]) => d.afternoon) },
      ],
    })
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(container.current)
    return () => { observer.disconnect(); chart.dispose() }
  }, [grouped])
  return <div ref={container} className="sales-chart" role="img" aria-label="冰拿铁每日上午和下午销量曲线" />
}

function ToolEvidence({ call }: { call: ToolCall }) {
  return <details className="tool-evidence">
    <summary><span className="tool-icon"><Wrench size={13} /></span><span>{toolNames[call.tool] ?? call.tool}</span><span className={call.ok === false ? 'tool-status failure' : 'tool-status'}>{call.result === undefined ? '查询中' : call.ok === false ? '失败' : '已返回'}</span><ChevronDown size={14} /></summary>
    <div className="tool-detail"><div><b>调用参数</b><pre>{JSON.stringify(call.input, null, 2)}</pre></div>{call.result !== undefined && <div><b>返回结果</b><pre>{JSON.stringify(call.result, null, 2)}</pre></div>}</div>
  </details>
}

function App() {
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [scenarioID, setScenarioID] = useState('promo')
  const [sales, setSales] = useState<Sale[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState(initialQuestion)
  const [loading, setLoading] = useState(false)
  const [pageError, setPageError] = useState('')
  const [correction, setCorrection] = useState(false)
  const [changing, setChanging] = useState(false)
  const nextID = useRef(1)
  const activeController = useRef<AbortController | null>(null)

  useEffect(() => {
    fetch('/api/scenarios').then(readJSON<Scenario[]>).then(setScenarios).catch((e) => setPageError(e.message))
  }, [])
  useEffect(() => {
    activeController.current?.abort()
    setLoading(false)
    setMessages([])
    setDraft(initialQuestion)
    fetch(`/api/series?scenario_id=${encodeURIComponent(scenarioID)}&product=${encodeURIComponent(range.product)}&start_date=${range.start_date}&end_date=${range.end_date}`)
      .then(readJSON<Sale[]>).then(setSales).catch((e) => setPageError(e.message))
  }, [scenarioID])

  async function send(question = draft) {
    const trimmed = question.trim()
    if (!trimmed || loading) return
    const id = nextID.current++
    setMessages((prev) => [...prev, { id: nextID.current++, role: 'user', text: trimmed }, { id, role: 'assistant', text: '', tools: [], pending: true }])
    setDraft('')
    setLoading(true)
    setPageError('')
    const controller = new AbortController()
    activeController.current = controller
    const update = (fn: (message: ChatMessage) => ChatMessage) => setMessages((prev) => prev.map((m) => m.id === id ? fn(m) : m))
    try {
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario_id: scenarioID, message: trimmed }), signal: controller.signal })
      if (!response.ok) await readJSON(response)
      if (!response.body) throw new Error('浏览器未收到流式响应')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      const handle = (event: StreamEvent) => {
        if (event.type === 'assistant_delta') update((m) => ({ ...m, text: m.text + (event.text ?? '') }))
        if (event.type === 'tool_start') update((m) => ({ ...m, tools: [...(m.tools ?? []), { tool: event.tool ?? '', input: event.input }] }))
        if (event.type === 'tool_result') update((m) => {
          const tools = [...(m.tools ?? [])]
          const index = tools.findIndex((t) => t.tool === event.tool && t.result === undefined)
          if (index >= 0) tools[index] = { ...tools[index], result: event.result, ok: event.ok }
          else tools.push({ tool: event.tool ?? '', input: event.input, result: event.result, ok: event.ok })
          return { ...m, tools }
        })
        if (event.type === 'error') update((m) => ({ ...m, error: event.message ?? '分析失败' }))
        if (event.type === 'done') finished = true
      }
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split(/\r?\n\r?\n/)
        buffer = frames.pop() ?? ''
        for (const frame of frames) {
          const line = frame.split(/\r?\n/).find((part) => part.startsWith('data: '))
          if (line) handle(JSON.parse(line.slice(6)) as StreamEvent)
        }
      }
      if (!finished) update((m) => ({ ...m, error: m.error ?? '连接中断，请重试' }))
    } catch (error) {
      if (!controller.signal.aborted) update((m) => ({ ...m, error: error instanceof Error ? error.message : '请求失败' }))
    } finally {
      if (activeController.current === controller) { activeController.current = null; setLoading(false) }
      update((m) => ({ ...m, pending: false }))
    }
  }

  async function changeCorrection() {
    setChanging(true)
    setPageError('')
    try {
      await readJSON(await fetch('/api/scenarios/promo/stockout-correction', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !correction }) }))
      setCorrection(!correction)
    } catch (error) { setPageError(error instanceof Error ? error.message : '数据修正失败') }
    finally { setChanging(false) }
  }

  const previous = sales.filter((s) => s.date < '2026-11-20').reduce((n, s) => n + s.units, 0)
  const current = sales.filter((s) => s.date >= '2026-11-20').reduce((n, s) => n + s.units, 0)
  const change = previous ? ((current - previous) / previous * 100).toFixed(1) : '—'
  const activeScenario = scenarios.find((s) => s.id === scenarioID)
  const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant')

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Sparkles size={19} /></div><div><strong>店知</strong><small>SHOP INSIGHT</small></div></div>
      <div className="sidebar-heading">经营工作台</div>
      <div className="nav-item active"><BarChart3 size={17} /> 智能诊断 <span className="nav-pill">DEMO</span></div>
      <div className="sidebar-heading scenario-heading">演示场景</div>
      <div className="scenario-list">{scenarios.map((scenario, index) => <button key={scenario.id} type="button" className={`scenario-item ${scenarioID === scenario.id ? 'selected' : ''}`} onClick={() => setScenarioID(scenario.id)}><span className="scenario-letter">{String.fromCharCode(65 + index)}</span><span>{scenario.name.replace(/^场景 [A-C] · /, '')}<small>{scenario.description}</small></span>{scenarioID === scenario.id && <Check size={15} />}</button>)}</div>
      <div className="sidebar-bottom"><Database size={15} /><span>当前使用模拟经营数据<br /><b>非真实门店记录</b></span></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumbs">经营工作台 <span>/</span> 智能诊断</div><span className="top-badge"><span className="live-dot" /> 演示环境</span></header>
      <div className="content-wrap"><div className="page-heading"><div><div className="eyebrow">BUSINESS DIAGNOSIS <span /></div><h1>找出变化背后的原因<span className="heading-dot">.</span></h1><p>从数据出发，追踪线索，让每一次经营决策都有据可依。</p></div><span className="data-tag"><Database size={14} /> 模拟数据</span></div>
        <div className="workspace-grid">
          <section className="insight-column"><div className="section-label">01 / 数据概览</div><div className="overview-card"><div className="card-overline">正在观察 <span>·</span> {activeScenario?.name ?? '场景 A'}</div><div className="metric-row"><div><div className="metric-label">冰拿铁 · 近 7 日销量</div><div className="metric-value">{current || '—'}<span>杯</span></div></div><div className="metric-change">{change}% <small>较前 7 日</small></div></div><div className="chart-head"><strong>销量趋势</strong><span>11.13 — 11.26</span></div><SalesChart sales={sales} /><div className="chart-note"><span className="note-line" /> 11.20 起进入本期观察窗口</div></div>
            <div className="section-label second-label">02 / 证据更新</div><div className="update-card"><div className="update-icon"><RefreshCw size={18} /></div><div className="update-copy"><strong>新证据会改变判断</strong><p>给场景 A 补充“下午缺货 3 小时”的库存记录，再请助手重新分析。</p></div><button type="button" className="update-button" disabled={scenarioID !== 'promo' || changing || loading} onClick={changeCorrection}>{changing ? '处理中' : correction ? '撤销修正' : '补充记录'} <ArrowRight size={14} /></button></div>{correction && scenarioID === 'promo' && <div className="correction-tip"><Check size={13} /> 已补充库存证据，请重新发起诊断以观察判断变化。</div>}
            <div className="method-card"><CircleHelp size={17} /><p>结论会区分事实、可能原因和未知项。工具调用参数与结果会在右侧对话中展示。</p></div>
          </section>

          <section className="chat-column"><div className="chat-header"><div className="assistant-icon"><Sparkles size={18} /></div><div><strong>经营诊断助手</strong><small>基于 Claude Agent SDK · 可调用经营工具</small></div><span className="assistant-state"><span className="live-dot" /> 在线</span></div>
            <div className="chat-scroll"><div className="chat-inner">{messages.length === 0 && <div className="empty-chat"><div className="empty-icon"><Sparkles size={24} /></div><h2>今天想了解什么经营变化？</h2><p>描述你发现的问题，助手会查询销量、促销、库存和外部背景，再给出带证据的判断。</p><button type="button" onClick={() => send(initialQuestion)}><span>试试：冰拿铁最近卖得少了</span><ArrowRight size={15} /></button></div>}
              {messages.map((m) => <Message key={m.id} align={m.role === 'user' ? 'end' : 'start'} className="chat-message"><MessageAvatar className={m.role === 'assistant' ? 'avatar-ai' : 'avatar-user'}>{m.role === 'assistant' ? <Sparkles size={14} /> : '我'}</MessageAvatar><MessageContent><div className="speaker-label">{m.role === 'assistant' ? '店知助手' : '你'}</div><Bubble variant={m.role === 'assistant' ? 'secondary' : 'default'} align={m.role === 'user' ? 'end' : 'start'} className="message-bubble"><BubbleContent className="bubble-text">{m.text || (m.pending ? <span className="thinking"><LoaderCircle size={14} className="spin" /> 正在查找线索…</span> : '暂无回复')}</BubbleContent></Bubble>{m.tools?.map((call, index) => <ToolEvidence key={`${index}-${call.tool}`} call={call} />)}{m.error && <div className="message-error">{m.error}</div>}</MessageContent></Message>)}
              {latestAssistant && !latestAssistant.pending && <div className="followup"><button type="button" disabled={loading} onClick={() => send('请结合目前所有证据重新分析，并说明你的判断是否变化。')}>基于最新证据重新判断 <ArrowRight size={13} /></button></div>}</div></div>
            <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send() }}><InputGroup className="composer-group"><InputGroupTextarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }} placeholder="描述你的经营问题…" rows={2} disabled={loading} /><InputGroupAddon align="block-end" className="composer-actions"><span>Enter 发送 · Shift + Enter 换行</span><InputGroupButton type="submit" size="icon-sm" disabled={loading || !draft.trim()} aria-label="发送问题">{loading ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />}</InputGroupButton></InputGroupAddon></InputGroup><div className="composer-foot">分析结果仅基于模拟数据，请结合实际经营核实。</div></form>
          </section>
        </div>{pageError && <div className="global-error">{pageError}</div>}
      </div>
    </main>
  </div>
}

export default App
