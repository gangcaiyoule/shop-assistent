import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import * as echarts from 'echarts'
import { ArrowRight, BarChart3, Check, ChevronDown, CircleHelp, Database, LoaderCircle, RefreshCw, Send, Sparkles, Wrench } from 'lucide-react'
import { Message, MessageContent, MessageAvatar } from '@/components/ui/message'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { InputGroup, InputGroupTextarea, InputGroupAddon, InputGroupButton } from '@/components/ui/input-group'
import { readActiveConversation, rememberConversation, type Conversation, type ToolCall } from '@/lib/conversation'

type Scenario = { id: string; name: string; description: string }
type Sale = { date: string; time_slot: string; units: number; orders: number; revenue: number }
type ChatMessage = { id: number; role: 'user' | 'assistant'; text: string; tools?: ToolCall[]; error?: string; pending?: boolean }
type StreamEvent = { type: 'assistant_delta'; text: string }
  | ({ type: 'tool_start' | 'tool_result' } & ToolCall)
  | { type: 'error'; message: string }
  | { type: 'done' }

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
  const [initialConversation] = useState(readActiveConversation)
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [scenarioID, setScenarioID] = useState(initialConversation?.scenario_id ?? 'promo')
  const [sales, setSales] = useState<Sale[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState(initialQuestion)
  const [loading, setLoading] = useState(false)
  const [restoring, setRestoring] = useState(initialConversation !== null)
  const [pageError, setPageError] = useState('')
  const [correction, setCorrection] = useState<boolean | null>(null)
  const [changing, setChanging] = useState(false)
  const nextID = useRef(1)
  const conversationID = useRef(initialConversation?.id ?? null)
  const activeController = useRef<AbortController | null>(null)
  const historyController = useRef<AbortController | null>(null)

  useEffect(() => {
    fetch('/api/scenarios').then(readJSON<Scenario[]>).then(setScenarios).catch((e) => setPageError(e.message))
  }, [])
  useEffect(() => {
    if (scenarioID !== 'promo') return
    const controller = new AbortController()
    fetch('/api/scenarios/promo/stockout-correction', { signal: controller.signal })
      .then(readJSON<{ enabled: boolean }>)
      .then(({ enabled }) => { if (!controller.signal.aborted) setCorrection(enabled) })
      .catch((e) => { if (!controller.signal.aborted) setPageError(e.message) })
    return () => controller.abort()
  }, [scenarioID])
  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/series?scenario_id=${encodeURIComponent(scenarioID)}&product=${encodeURIComponent(range.product)}&start_date=${range.start_date}&end_date=${range.end_date}`, { signal: controller.signal })
      .then(readJSON<Sale[]>).then((result) => { if (!controller.signal.aborted) setSales(result) })
      .catch((e) => { if (!controller.signal.aborted) setPageError(e.message) })
    return () => controller.abort()
  }, [scenarioID])
  useEffect(() => {
    if (!initialConversation) return
    const controller = new AbortController()
    historyController.current = controller
    fetch(`/api/conversations/${encodeURIComponent(initialConversation.id)}`, { signal: controller.signal })
      .then((response) => response.status === 404 ? null : readJSON<Conversation>(response))
      .then((conversation) => {
        if (controller.signal.aborted) return
        if (!conversation || conversation.scenario_id !== initialConversation.scenario_id) {
          conversationID.current = null
          rememberConversation(null)
          return
        }
        const history = conversation.turns.flatMap<ChatMessage>((turn) => [
          { id: nextID.current++, role: 'user', text: turn.question },
          { id: nextID.current++, role: 'assistant', text: turn.answer, tools: turn.tools,
            error: turn.error ?? (turn.finished ? undefined : '上次分析尚未完成，可以重新发起分析。') },
        ])
        setMessages(history)
        if (history.length > 0) setDraft('')
      })
      .catch((e) => { if (!controller.signal.aborted) setPageError(e.message) })
      .finally(() => {
        if (!controller.signal.aborted) {
          historyController.current = null
          setRestoring(false)
        }
      })
    return () => controller.abort()
  }, [initialConversation])
  useEffect(() => () => activeController.current?.abort(), [])

  function resetConversation(nextScenario = scenarioID) {
    activeController.current?.abort()
    activeController.current = null
    historyController.current?.abort()
    historyController.current = null
    conversationID.current = null
    rememberConversation(null)
    setLoading(false)
    setRestoring(false)
    setMessages([])
    setDraft(initialQuestion)
    setPageError('')
    if (nextScenario !== scenarioID) {
      setCorrection(null)
      setSales([])
      setScenarioID(nextScenario)
    }
  }

  async function send(question = draft) {
    const trimmed = question.trim()
    if (!trimmed || activeController.current || restoring || changing) return
    const userID = nextID.current++
    const id = nextID.current++
    setMessages((prev) => [...prev, { id: userID, role: 'user', text: trimmed }, { id, role: 'assistant', text: '', tools: [], pending: true }])
    setDraft('')
    setLoading(true)
    setPageError('')
    const controller = new AbortController()
    activeController.current = controller
    const update = (fn: (message: ChatMessage) => ChatMessage) => setMessages((prev) => prev.map((m) => m.id === id ? fn(m) : m))
    try {
      let activeID = conversationID.current
      if (!activeID) {
        const created = await fetch('/api/conversations', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scenario_id: scenarioID }), signal: controller.signal,
        }).then(readJSON<Conversation>)
        if (controller.signal.aborted) return
        activeID = created.id
        conversationID.current = activeID
        rememberConversation({ id: activeID, scenario_id: created.scenario_id })
      }
      const response = await fetch(`/api/conversations/${encodeURIComponent(activeID)}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }), signal: controller.signal,
      })
      if (!response.ok) await readJSON(response)
      if (!response.body) throw new Error('浏览器未收到流式响应')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      const handle = (event: StreamEvent) => {
        if (event.type === 'assistant_delta') update((m) => ({ ...m, text: m.text + (event.text ?? '') }))
        if (event.type === 'tool_start') update((m) => ({ ...m, tools: [...(m.tools ?? []), { call_id: event.call_id, tool: event.tool, input: event.input }] }))
        if (event.type === 'tool_result') update((m) => {
          const tools = [...(m.tools ?? [])]
          const index = tools.findIndex((t) => t.call_id === event.call_id)
          const result = { call_id: event.call_id, tool: event.tool, input: event.input, result: event.result, ok: event.ok }
          if (index >= 0) tools[index] = result
          else tools.push(result)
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
      if (!controller.signal.aborted) update((m) => ({
        ...m, pending: false,
        tools: m.tools?.map((call) => call.result === undefined ? { ...call, ok: false, result: { error: '调用已中断' } } : call),
      }))
    }
  }

  async function changeCorrection() {
    if (correction === null) return
    setChanging(true)
    setPageError('')
    try {
      const { enabled } = await readJSON<{ enabled: boolean }>(await fetch('/api/scenarios/promo/stockout-correction', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !correction }) }))
      setCorrection(enabled)
    } catch (error) { setPageError(error instanceof Error ? error.message : '数据修正失败') }
    finally { setChanging(false) }
  }

  const previous = sales.filter((s) => s.date < '2026-11-20').reduce((n, s) => n + s.units, 0)
  const current = sales.filter((s) => s.date >= '2026-11-20').reduce((n, s) => n + s.units, 0)
  const change = previous ? ((current - previous) / previous * 100).toFixed(1) : '—'
  const activeScenario = scenarios.find((s) => s.id === scenarioID)
  const hasDiagnosisEvidence = messages.some((m) => !m.pending && !m.error && m.tools?.some((call) => call.ok))
  const chatBusy = loading || restoring || changing

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Sparkles size={19} /></div><div><strong>店知</strong><small>SHOP INSIGHT</small></div></div>
      <div className="sidebar-heading">经营工作台</div>
      <div className="nav-item active"><BarChart3 size={17} /> 智能诊断 <span className="nav-pill">DEMO</span></div>
      <div className="sidebar-heading scenario-heading">演示场景</div>
      <div className="scenario-list">{scenarios.map((scenario, index) => <button key={scenario.id} type="button" className={`scenario-item ${scenarioID === scenario.id ? 'selected' : ''}`} disabled={changing} onClick={() => { if (scenario.id !== scenarioID) resetConversation(scenario.id) }}><span className="scenario-letter">{String.fromCharCode(65 + index)}</span><span>{scenario.name.replace(/^场景 [A-C] · /, '')}<small>{scenario.description}</small></span>{scenarioID === scenario.id && <Check size={15} />}</button>)}</div>
      <div className="sidebar-bottom"><Database size={15} /><span>当前使用模拟经营数据<br /><b>非真实门店记录</b></span></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumbs">经营工作台 <span>/</span> 智能诊断</div><span className="top-badge"><span className="live-dot" /> 演示环境</span></header>
      <div className="content-wrap"><div className="page-heading"><div><div className="eyebrow">BUSINESS DIAGNOSIS <span /></div><h1>找出变化背后的原因<span className="heading-dot">.</span></h1><p>从数据出发，追踪线索，让每一次经营决策都有据可依。</p></div><span className="data-tag"><Database size={14} /> 模拟数据</span></div>
        <div className="workspace-grid">
          <section className="insight-column"><div className="section-label">01 / 数据概览</div><div className="overview-card"><div className="card-overline">正在观察 <span>·</span> {activeScenario?.name ?? '场景 A'}</div><div className="metric-row"><div><div className="metric-label">冰拿铁 · 近 7 日销量</div><div className="metric-value">{current || '—'}<span>杯</span></div></div><div className="metric-change">{change}% <small>较前 7 日</small></div></div><div className="chart-head"><strong>销量趋势</strong><span>11.13 — 11.26</span></div><SalesChart sales={sales} /><div className="chart-note"><span className="note-line" /> 11.20 起进入本期观察窗口</div></div>
            <div className="section-label second-label">02 / 证据更新</div><div className="update-card"><div className="update-icon"><RefreshCw size={18} /></div><div className="update-copy"><strong>新证据会改变判断</strong><p>为场景 A 本期每天补记 3 小时缺货，再请助手重新分析。</p></div><button type="button" className="update-button" disabled={scenarioID !== 'promo' || correction === null || changing || loading} onClick={changeCorrection}>{changing ? '处理中' : correction ? '撤销修正' : '补充记录'} <ArrowRight size={14} /></button></div>{correction && scenarioID === 'promo' && <div className="correction-tip"><Check size={13} /> 已补充库存证据，请重新发起诊断以观察判断变化。</div>}
            <div className="method-card"><CircleHelp size={17} /><p>结论会区分事实、可能原因和未知项。工具调用参数与结果会在右侧对话中展示。</p></div>
          </section>

          <section className="chat-column"><div className="chat-header"><div className="assistant-icon"><Sparkles size={18} /></div><div><strong>经营诊断助手</strong><small>基于 Claude Agent SDK · 可调用经营工具</small></div><button type="button" className="assistant-state new-conversation" disabled={!restoring && messages.length === 0 && !conversationID.current} onClick={() => resetConversation()}>新对话</button></div>
            <div className="chat-scroll"><div className="chat-inner">
              {restoring && <div className="empty-chat" role="status"><LoaderCircle size={18} className="spin" /> 正在恢复对话…</div>}
              {!restoring && messages.length === 0 && <div className="empty-chat"><div className="empty-icon"><Sparkles size={24} /></div><h2>今天想了解什么经营变化？</h2><p>描述你发现的问题，助手会查询销量、促销、库存和外部背景，再给出带证据的判断。</p><button type="button" disabled={chatBusy} onClick={() => send(initialQuestion)}><span>试试：冰拿铁最近卖得少了</span><ArrowRight size={15} /></button></div>}
              {messages.map((m) => <Message key={m.id} align={m.role === 'user' ? 'end' : 'start'} className="chat-message"><MessageAvatar className={m.role === 'assistant' ? 'avatar-ai' : 'avatar-user'}>{m.role === 'assistant' ? <Sparkles size={14} /> : '我'}</MessageAvatar><MessageContent><div className="speaker-label">{m.role === 'assistant' ? '店知助手' : '你'}</div><Bubble variant={m.role === 'assistant' ? 'secondary' : 'default'} align={m.role === 'user' ? 'end' : 'start'} className="message-bubble"><BubbleContent className="bubble-text">{m.text || (m.pending ? <span className="thinking"><LoaderCircle size={14} className="spin" /> 正在查找线索…</span> : '暂无回复')}</BubbleContent></Bubble>{m.tools?.map((call) => <ToolEvidence key={call.call_id} call={call} />)}{m.error && <div className="message-error">{m.error}</div>}</MessageContent></Message>)}
              {hasDiagnosisEvidence && <div className="followup"><button type="button" disabled={chatBusy} onClick={() => send('请沿用上一轮诊断的商品和对比周期，重新查询库存及相关证据，再和上一轮结论比较，说明判断是否变化。')}>基于最新证据重新判断 <ArrowRight size={13} /></button></div>}</div></div>
            <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send() }}><InputGroup className="composer-group"><InputGroupTextarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} placeholder="描述你的经营问题…" rows={2} disabled={chatBusy} /><InputGroupAddon align="block-end" className="composer-actions"><span>Enter 发送 · Shift + Enter 换行</span><InputGroupButton type="submit" size="icon-sm" disabled={chatBusy || !draft.trim()} aria-label="发送问题">{loading ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />}</InputGroupButton></InputGroupAddon></InputGroup><div className="composer-foot">分析结果仅基于模拟数据，请结合实际经营核实。</div></form>
          </section>
        </div>{pageError && <div className="global-error">{pageError}</div>}
      </div>
    </main>
  </div>
}

export default App
