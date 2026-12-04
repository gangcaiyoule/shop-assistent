import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { DesktopXianyuStore, StoreCommand, StoreConfig, StoreProduct, StoreStatus } from '../../../../desktop/xianyu-store-contract'
import { storeConfigSchema } from '../../../../desktop/xianyu-store-contract'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Message, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem, MessageScrollerButton } from '@/components/ui/message-scroller'
import { Check, CircleAlert, ExternalLink, HardDrive, LoaderCircle, MessageCircle, PauseCircle, Play, Plus, RefreshCw, Save, Store, Trash2 } from '@/components/icons'
import { errorMessage } from '@/lib/errors'
import './xianyu-workspace.css'

const stateLabels = { stopped: '托管已暂停', starting: '正在准备', running: '正在自动接待', blocked: '需要处理' }
const resultLabels = { confirmed: '已发送并核实', uncertain: '发送结果待核实', skipped: '未发送', done: '已记录' }
const actionLabels = { reply: '回复顾客', delivery: '付款后文字交付', handoff: '会话交接', start: '开启托管', pause: '暂停托管', rules: '更新规则', error: '执行中断' }
const blankProduct = (): StoreProduct => ({ itemId: '', title: '', enabled: true, price: 0, floorPrice: 0, facts: '', shipping: '', dispatch: '', instructions: '', deliveryText: '' })
function time(value?: string) { return value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai', hourCycle: 'h23' }).format(new Date(value)) : '尚未检查' }

export function XianyuWorkspace({ api, active, headerActions }: { api: DesktopXianyuStore; active: boolean; headerActions?: ReactNode }) {
  const [status, setStatus] = useState<StoreStatus | null>(null)
  const [view, setView] = useState('inbox')
  const [diagnosticOpen, setDiagnosticOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const [config, setConfig] = useState<StoreConfig | null>(null)
  const [dirty, setDirty] = useState(false)
  const [copyRules, setCopyRules] = useState(false)
  const accountRef = useRef<string | null>(null)
  const candidateRef = useRef<string | undefined>(undefined)
  const formCache = useRef(new Map<string, { config: StoreConfig | null; dirty: boolean; drafts: Record<string, string>; bindings: Record<string, string>; selected: string | null }>())
  const currentForm = useRef({ config, dirty, drafts, bindings, selected })
  currentForm.current = { config, dirty, drafts, bindings, selected }
  const busyRef = useRef(false), mounted = useRef(true), epoch = useRef(0)
  const accept = useCallback((result: StoreStatus) => {
    if (candidateRef.current !== result.sellerCandidate?.account) { setCopyRules(false); candidateRef.current = result.sellerCandidate?.account }
    const nextAccount = result.account ?? ''
    if (accountRef.current !== nextAccount) {
      if (accountRef.current !== null) formCache.current.set(accountRef.current, currentForm.current)
      const cached = formCache.current.get(nextAccount)
      setConfig(cached?.config ?? result.config); setDirty(cached?.dirty ?? false)
      setDrafts(cached?.drafts ?? {}); setBindings(cached?.bindings ?? {})
      setSelected(cached?.selected && result.conversations.some(c => c.key === cached.selected) ? cached.selected : result.conversations[0]?.key ?? null)
      setCopyRules(false); accountRef.current = nextAccount
    } else { setConfig(c => c ?? result.config); setSelected(key => key && result.conversations.some(c => c.key === key) ? key : result.conversations[0]?.key ?? null) }
    setStatus(result)
  }, [])
  const reload = useCallback(async () => {
    if (busyRef.current) return
    const token = ++epoch.current
    try { const result = await api.command({ method: 'status' }); if (mounted.current && token === epoch.current) accept(result) }
    catch (cause) { if (mounted.current && token === epoch.current) setError(errorMessage(cause, '无法读取闲鱼托管状态。')) }
  }, [api, accept])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++ } }, [])
  useEffect(() => { if (!active) return; void reload(); const id = setInterval(() => void reload(), 2000); return () => clearInterval(id) }, [active, reload])
  async function command(input: StoreCommand, success?: string) {
    if (busyRef.current && input.method !== 'stop' && input.method !== 'takeover') return null
    busyRef.current = true; setBusy(true); setError(null); setNotice(null); epoch.current++
    try { const result = await api.command(input); if (mounted.current) { accept(result); if (input.method === 'inspect') setDiagnosticOpen(true); if (success) setNotice(success) } return result }
    catch (cause) { if (mounted.current) setError(errorMessage(cause, '操作未完成，请重试。')); return null }
    finally { busyRef.current = false; if (mounted.current) setBusy(false) }
  }
  const current = status?.conversations.find(c => c.key === selected)
  const product = status?.config.products.find(p => p.itemId === (current?.itemId ?? current?.assignedItemId))
  const running = status?.state === 'running' || status?.state === 'starting'
  const pending = status?.conversations.filter(c => c.mode === 'human' && c.reason !== '店主已接手。').length ?? 0
  const uncertain = status?.records.some(r => r.conversationKey === current?.key && r.status === 'uncertain')
  function edit(index: number, patch: Partial<StoreProduct>) { setConfig(c => c && { ...c, products: c.products.map((p, i) => i === index ? { ...p, ...patch } : p) }); setDirty(true) }
  async function save() {
    const parsed = storeConfigSchema.safeParse(config)
    if (!parsed.success) { setError(parsed.error.issues.map(i => { const index = typeof i.path[1] === 'number' ? `商品 ${i.path[1] + 1}：` : ''; return index + i.message }).slice(0, 3).join('；')); return }
    if (await command({ method: 'save', config: parsed.data }, '商品规则已保存，后续新回复将使用这些规则。')) { setDirty(false); setConfig(parsed.data) }
  }
  async function switchSeller() {
    const candidate = status?.sellerCandidate
    if (!candidate) return
    let copied: StoreConfig | undefined
    if (copyRules && !candidate.hasSavedData) {
      const parsed = storeConfigSchema.safeParse(config)
      if (!parsed.success) { setError('当前商品规则尚未填写完整，请完善规则或取消复制后切换。'); return }
      copied = parsed.data
    }
    const result = await command({ method: 'switchSeller', account: candidate.account, ...(copied ? { config: copied } : {}) })
    if (result?.account === candidate.account && !result.sellerCandidate) { setNotice(result.message); setDiagnosticOpen(true); setView('rules') }
  }
  return <section className="xianyu-workspace" aria-label="闲鱼托管">
    <header className="xianyu-heading">
      <div className="xianyu-title-row"><div><div className="xianyu-inline"><h1>闲鱼托管</h1>{status && <Badge variant={status.state === 'blocked' ? 'destructive' : status.state === 'running' ? 'default' : 'outline'}>{stateLabels[status.state]}</Badge>}</div><p>按你的经营规则，接待顾客、回答咨询、跟进购买意向。</p></div>{headerActions}</div>
      <div className="xianyu-account-row"><span className="xianyu-store-icon"><Store aria-hidden="true" /></span><div className="xianyu-account"><h2>{status?.accountName ? `${status.accountName} · ${status.account}` : status?.account ?? '连接你的闲鱼店铺'}</h2><p>{status?.connected ? '闲鱼消息连接已建立 · 实时接收顾客消息' : '托管使用独立登录资料 · 首次需本人扫码'}</p></div><div className="xianyu-inline xianyu-account-actions"><Button variant="outline" disabled={busy} onClick={() => void command({ method: 'detectSeller' })}>识别 / 切换卖家</Button><Button variant="outline" disabled={busy} onClick={() => void command({ method: 'inspect' }, undefined)}>检查连接（不回复）</Button><Button variant="outline" disabled={busy} onClick={() => void command({ method: 'openBrowser' })}><ExternalLink data-icon="inline-start" />{status?.connected ? '查看浏览器' : '打开浏览器登录'}</Button><Button disabled={(busy && !running) || !status || (!running && (dirty || !!status.sellerCandidate || !status.config.products.some(p => p.enabled)))} onClick={() => void command({ method: running ? 'stop' : 'start' })}>{busy ? <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" /> : running ? <PauseCircle data-icon="inline-start" /> : <Play data-icon="inline-start" />}{running ? '暂停托管' : '开启托管'}</Button></div></div>
      <ToggleGroup type="single" value={view} onValueChange={value => { if (value) setView(value) }} spacing={2} aria-label="闲鱼托管页面" className="xianyu-pages"><ToggleGroupItem value="inbox">接待会话 {status && <Badge variant="secondary">{status.conversations.length}</Badge>}</ToggleGroupItem><ToggleGroupItem value="rules">商品与规则{dirty && ' · 未保存'}</ToggleGroupItem><ToggleGroupItem value="history">执行记录</ToggleGroupItem></ToggleGroup>
    </header>
    <div className="xianyu-feedback" aria-live="polite">{error && <Alert variant="destructive"><CircleAlert /><AlertTitle>操作未完成</AlertTitle><AlertDescription>{error}<Button variant="link" size="sm" onClick={() => void reload()}>重新检查</Button></AlertDescription></Alert>}{notice && <p role="status">{notice}</p>}{status?.state === 'blocked' && <Alert><CircleAlert /><AlertTitle>托管已停止</AlertTitle><AlertDescription>{status.message}{status.retryAfter && ` 冷却截止：${time(status.retryAfter)}`}<Button variant="link" size="sm" disabled={busy} onClick={() => void command({ method: 'openBrowser' })}>打开浏览器处理</Button></AlertDescription></Alert>}</div>
    {status?.sellerCandidate && <div className="xianyu-seller-switch"><Alert><Store /><AlertTitle>检测到其他卖家账号</AlertTitle><AlertDescription><p>当前托管卖家：{status.accountName ?? status.account ?? '尚未绑定'}{status.accountName && `（${status.account}）`}</p><p>浏览器登录卖家：{status.sellerCandidate.name ?? status.sellerCandidate.account}{status.sellerCandidate.name && `（${status.sellerCandidate.account}）`}</p><p>{status.sellerCandidate.hasSavedData ? '此卖家已有独立资料。切换后恢复该卖家的商品规则、会话和交付记录。' : '此卖家将使用独立资料。原卖家的会话、规则和订单交付记录会保留。'}</p>{!status.sellerCandidate.hasSavedData && <FieldGroup><Field orientation="horizontal"><Checkbox id="xy-copy-seller-rules" checked={copyRules} disabled={busy} onCheckedChange={value => setCopyRules(value === true)} /><FieldLabel htmlFor="xy-copy-seller-rules">复制当前表单中的商品规则到新卖家</FieldLabel></Field><FieldDescription>仅复制规则，复制的商品默认关闭；请核对新卖家的商品 ID 后再开启。未保存的表单也可复制。</FieldDescription></FieldGroup>}<p>确认后仅检查连接，托管保持暂停。专用浏览器保持登录卖家号，买家测试请使用其他浏览器或手机。</p><div className="xianyu-inline"><Button disabled={busy} onClick={() => void switchSeller()}>确认切换到此卖家</Button><Button variant="outline" disabled={busy} onClick={() => void command({ method: 'detectSeller' })}>重新识别</Button></div></AlertDescription></Alert></div>}
    {status?.diagnostic && <Collapsible className="xianyu-diagnostic" open={diagnosticOpen} onOpenChange={setDiagnosticOpen}><CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>{diagnosticOpen ? '收起连接检查结果' : '展开连接检查结果'}</CollapsibleTrigger><CollapsibleContent><Alert><AlertTitle>连接检查结果（不回复）</AlertTitle><AlertDescription><ul>{status.diagnostic.checks.map(check => <li key={check.label}>{check.ok ? '✓' : '待处理'} {check.label}：{check.detail}</li>)}</ul></AlertDescription></Alert></CollapsibleContent></Collapsible>}
    {!status ? <div className="xianyu-loading"><Skeleton className="h-8 w-56" /><Skeleton className="h-28 w-full" />{error && <Button variant="outline" onClick={() => void reload()}>重新加载</Button>}</div> : <>
      {view === 'inbox' && <div className="xianyu-inbox">
        <aside className="xianyu-conversations" aria-label="顾客会话列表"><div className="xianyu-list-heading"><span>最近会话</span><span>{pending} 个待接手</span></div>{status.conversations.length ? status.conversations.map(c => <Button key={c.key} variant="ghost" aria-pressed={c.key === selected} className="xianyu-conversation" onClick={() => setSelected(c.key)}><span className="xianyu-inline xianyu-list-row"><strong>{c.name}</strong><span>{time(c.updatedAt).split(' ').at(-1)}</span></span><span className="xianyu-preview">{c.messages.at(-1)?.text ?? '等待消息'}</span><Badge variant={c.mode === 'human' ? 'outline' : 'secondary'}>{c.mode === 'human' ? c.reason === '店主已接手。' ? '人工接待中' : '待你接手' : running ? 'AI 接待中' : '已暂停'}</Badge></Button>) : <p className="xianyu-list-empty">开启托管后，识别到的顾客会话会显示在这里。</p>}<p className="xianyu-list-note">自动接待仅对已配置的商品生效。你随时可以暂停或接手。</p></aside>
        {!current ? <Empty><EmptyHeader><EmptyMedia variant="icon"><MessageCircle /></EmptyMedia><EmptyTitle>先交代规则，再让 AI 接待</EmptyTitle><EmptyDescription>添加商品资料与最低售价，打开浏览器登录闲鱼，再开启托管。首次接入请先检查消息连接。</EmptyDescription></EmptyHeader><Button variant="outline" onClick={() => setView('rules')}>配置商品与规则</Button></Empty> : <section className="xianyu-detail" aria-label="会话详情">
          <div className="xianyu-chat-heading"><div><h2>{current.name}</h2><p>{current.mode === 'human' ? current.reason ?? '你已接手，此会话自动回复已暂停。' : running ? 'AI 正在接待' : '托管已暂停'}</p></div><Button variant="outline" disabled={busy || (!!uncertain && current.mode === 'human')} onClick={() => void command({ method: 'takeover', key: current.key, human: current.mode !== 'human' })}>{current.mode === 'human' ? '交回 AI' : '接手会话'}</Button></div>
          <div className="xianyu-chat-columns"><div className="xianyu-chat">
            <MessageScrollerProvider key={current.key} autoScroll><MessageScroller><MessageScrollerViewport><MessageScrollerContent className="xianyu-thread">{current.messages.map(m => { const record = status.records.find(r => r.conversationKey === current.key && ['reply', 'delivery'].includes(r.action) && r.text === m.text && r.status === 'confirmed'); return <MessageScrollerItem key={m.key} messageId={m.key}><Message align={m.direction === 'seller' ? 'end' : 'start'}><MessageContent><MessageHeader>{m.direction === 'buyer' ? current.name : m.direction === 'seller' ? record?.basis === '店主手动回复' ? '你 · 人工回复' : record ? '店知 · 自动回复' : '卖家回复' : '系统或其他消息'}</MessageHeader><Bubble variant={m.direction === 'seller' ? 'default' : 'muted'} align={m.direction === 'seller' ? 'end' : 'start'}><BubbleContent>{m.text}</BubbleContent></Bubble>{record && <MessageFooter><Check aria-hidden="true" />已发送并核实</MessageFooter>}</MessageContent></Message></MessageScrollerItem> })}</MessageScrollerContent></MessageScrollerViewport><MessageScrollerButton /></MessageScroller></MessageScrollerProvider>
            {current.mode === 'human' && current.reason && current.reason !== '店主已接手。' && <Alert><CircleAlert /><AlertTitle>需要你处理</AlertTitle><AlertDescription>{current.reason}</AlertDescription></Alert>}
            <div className="xianyu-reply"><Field><FieldLabel className="sr-only" htmlFor="xianyu-reply">回复 {current.name}</FieldLabel><Textarea id="xianyu-reply" value={drafts[current.key] ?? ''} maxLength={1000} onChange={e => setDrafts(d => ({ ...d, [current.key]: e.target.value }))} disabled={busy || current.mode !== 'human' || status.state !== 'running' || uncertain} placeholder={current.mode === 'human' ? '输入回复，发送给顾客…' : '接手后，可在这里回复顾客…'} /><div className="xianyu-reply-footer"><span>{uncertain ? '请在浏览器核实发送结果' : current.mode === 'human' ? '你正在回复' : running ? 'AI 接待中' : '托管已暂停'}</span><Button size="sm" disabled={busy || current.mode !== 'human' || status.state !== 'running' || uncertain || !drafts[current.key]?.trim()} onClick={() => { const key = current.key; const text = drafts[key]; void command({ method: 'send', key, text }).then(result => { if (result?.records.some(r => r.conversationKey === key && r.text === text && r.status === 'confirmed')) setDrafts(d => ({ ...d, [key]: '' })) }) }}>发送回复</Button></div></Field></div>
          </div><aside className="xianyu-context" aria-label="商品与回复依据">{product ? <><Store aria-hidden="true" /><h3>{product.title}</h3><p className="xianyu-price">¥{product.price}</p><dl><div><dt>最低售价</dt><dd>¥{product.floorPrice}</dd></div><div><dt>运费规则</dt><dd>{product.shipping}</dd></div><div><dt>发货时间</dt><dd>{product.dispatch}</dd></div></dl><h3>商品事实</h3><p>{product.facts}</p><Button variant="link" size="sm" onClick={() => setView('rules')}>查看商品规则<ExternalLink data-icon="inline-end" /></Button></> : <><h3>请确认会话商品</h3><p>消息没有提供可确认的商品信息时，由你指定关联商品。核对浏览器后，再交给 AI。</p></>}
            <FieldGroup><Field><FieldLabel htmlFor="xianyu-bind">关联商品</FieldLabel><Select value={bindings[current.key] ?? current.itemId ?? current.assignedItemId ?? ''} onValueChange={id => setBindings(b => ({ ...b, [current.key]: id }))}><SelectTrigger id="xianyu-bind" className="w-full" disabled={busy}><SelectValue placeholder="选择已配置商品" /></SelectTrigger><SelectContent><SelectGroup>{status.config.products.filter(p => p.enabled).map(p => <SelectItem key={p.itemId} value={p.itemId}>{p.title}</SelectItem>)}</SelectGroup></SelectContent></Select><FieldDescription>请核对商品 ID，避免回复错误的商品信息。</FieldDescription></Field><Button variant="outline" size="sm" disabled={busy || uncertain || !(bindings[current.key] ?? current.assignedItemId ?? current.itemId)} onClick={() => void command({ method: 'bindProduct', key: current.key, itemId: bindings[current.key] ?? current.assignedItemId ?? current.itemId! }, '已确认关联商品，后续咨询交给 AI 接待。')}>确认商品并交给 AI</Button></FieldGroup>
            <Alert><AlertDescription>购买意向不等于已付款。文字交付需核实官方订单；无法核实时转人工。改价、退款与实物发货由你处理。</AlertDescription></Alert>
          </aside></div>
        </section>}
      </div>}
      {view === 'rules' && config && <div className="xianyu-settings"><div className="xianyu-section-heading"><div><h2>把经营边界交代清楚</h2><p>填写商品链接中的数字 ID。资料不足或超出规则时，AI 会转人工。</p></div><Button variant="outline" disabled={busy || config.products.length >= 50} onClick={() => { setConfig(c => c && { ...c, products: [...c.products, blankProduct()] }); setDirty(true) }}><Plus data-icon="inline-start" />添加商品</Button></div>
        {!config.products.length && <Empty><EmptyHeader><EmptyTitle>还没有托管商品</EmptyTitle><EmptyDescription>添加一件商品，填好成色、配件、价格与运费，就能准备接待。</EmptyDescription></EmptyHeader><Button variant="outline" onClick={() => { setConfig(c => c && { ...c, products: [blankProduct()] }); setDirty(true) }}>添加第一件商品</Button></Empty>}
        {config.products.map((p, i) => <section className="xianyu-product-editor" key={i} aria-label={`商品 ${i + 1}`}><div className="xianyu-product-heading"><h3>{p.title || `商品 ${i + 1}`}</h3><Button variant="ghost" size="icon-sm" aria-label={`移除商品 ${i + 1}`} disabled={busy} onClick={() => { setConfig(c => c && { ...c, products: c.products.filter((_, index) => index !== i) }); setDirty(true) }}><Trash2 /></Button></div><FieldGroup className="xianyu-fields">
          <Field><FieldLabel htmlFor={`xy-id-${i}`}>闲鱼商品 ID</FieldLabel><Input id={`xy-id-${i}`} placeholder="例如商品链接中 id= 后的数字" value={p.itemId} onChange={e => edit(i, { itemId: e.target.value.trim() })} disabled={busy} /></Field>
          <Field><FieldLabel htmlFor={`xy-title-${i}`}>商品名称</FieldLabel><Input id={`xy-title-${i}`} value={p.title} maxLength={120} onChange={e => edit(i, { title: e.target.value })} disabled={busy} /></Field>
          <Field><FieldLabel htmlFor={`xy-price-${i}`}>展示价格（元）</FieldLabel><Input id={`xy-price-${i}`} type="number" min="0.01" step="0.01" value={p.price || ''} onChange={e => edit(i, { price: Number(e.target.value) })} disabled={busy} /></Field>
          <Field><FieldLabel htmlFor={`xy-floor-${i}`}>最低可接受价格（元）</FieldLabel><Input id={`xy-floor-${i}`} type="number" min="0.01" step="0.01" value={p.floorPrice || ''} onChange={e => edit(i, { floorPrice: Number(e.target.value) })} disabled={busy} /><FieldDescription>低于此价格转人工，不向顾客泄露底价。</FieldDescription></Field>
          <Field><FieldLabel htmlFor={`xy-shipping-${i}`}>运费规则</FieldLabel><Input id={`xy-shipping-${i}`} placeholder="例如：江浙沪包邮，其他地区另议" value={p.shipping} maxLength={1000} onChange={e => edit(i, { shipping: e.target.value })} disabled={busy} /></Field>
          <Field><FieldLabel htmlFor={`xy-dispatch-${i}`}>发货时间</FieldLabel><Input id={`xy-dispatch-${i}`} placeholder="例如：付款后 2 天内" value={p.dispatch} maxLength={500} onChange={e => edit(i, { dispatch: e.target.value })} disabled={busy} /></Field>
          <Field className="xianyu-field-wide"><FieldLabel htmlFor={`xy-facts-${i}`}>商品事实</FieldLabel><Textarea id={`xy-facts-${i}`} placeholder="填写真实成色、瑕疵、配件、功能情况。未提供的信息不会作为已知事实。" value={p.facts} rows={4} maxLength={6000} onChange={e => edit(i, { facts: e.target.value })} disabled={busy} /></Field>
          <Field className="xianyu-field-wide"><FieldLabel htmlFor={`xy-instructions-${i}`}>其他接待要求</FieldLabel><Textarea id={`xy-instructions-${i}`} placeholder="例如：语气简洁，不主动降价，不承诺额外赠品。" value={p.instructions} maxLength={2000} onChange={e => edit(i, { instructions: e.target.value })} disabled={busy} /></Field>
          <Field className="xianyu-field-wide"><FieldLabel htmlFor={`xy-delivery-${i}`}>付款后自动交付的文字（可选）</FieldLabel><Textarea id={`xy-delivery-${i}`} value={p.deliveryText ?? ''} maxLength={1000} placeholder="例如：十八街。不要把交付内容填入商品事实或其他接待要求。" onChange={e => edit(i, { deliveryText: e.target.value })} disabled={busy} /><FieldDescription>仅在官方订单的已付款状态、买家、商品和实付款核实一致后发送一次。不提供给普通客服模型。页面无法核实付款时转人工；不会仅凭聊天中的“已付款”发货。</FieldDescription></Field>
          <Field orientation="horizontal" className="xianyu-field-wide"><Checkbox id={`xy-enabled-${i}`} checked={p.enabled} onCheckedChange={value => edit(i, { enabled: value === true })} disabled={busy} /><FieldLabel htmlFor={`xy-enabled-${i}`}>为这件商品开启自动接待</FieldLabel></Field>
        </FieldGroup></section>)}
        <Alert><AlertTitle>自动执行范围</AlertTitle><AlertDescription>商品咨询和规则内议价自动回复；顾客不耐烦或要求人工时停止回答并提醒你。配置文字交付后，仅凭核实一致的官方已付款订单交付一次；改价、退款和实物发货由你处理。</AlertDescription></Alert><div className="xianyu-save"><span>{dirty ? '有未保存的修改' : '规则保存在本机'}</span><Button disabled={busy || !dirty} onClick={() => void save()}><Save data-icon="inline-start" />保存商品规则</Button></div>
      </div>}
      {view === 'history' && <div className="xianyu-history"><div className="xianyu-section-heading"><div><h2>每一步，都有处理结果</h2><p>已发送、未发送和待核实分别记录。最多保留最近 500 条。</p></div><Button variant="outline" size="sm" disabled={busy} onClick={() => void reload()}><RefreshCw data-icon="inline-start" />刷新</Button></div>{status.records.length ? <Table><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>顾客 / 事项</TableHead><TableHead>内容与依据</TableHead><TableHead>结果</TableHead></TableRow></TableHeader><TableBody>{status.records.map(r => <TableRow key={r.id}><TableCell>{time(r.at)}</TableCell><TableCell>{r.customer}<p>{actionLabels[r.action]}</p></TableCell><TableCell><p>{r.text}</p>{r.basis && <p className="xianyu-muted">依据：{r.basis}</p>}</TableCell><TableCell><Badge variant={r.status === 'uncertain' ? 'destructive' : 'outline'}>{resultLabels[r.status]}</Badge></TableCell></TableRow>)}</TableBody></Table> : <Empty><EmptyHeader><EmptyTitle>还没有执行记录</EmptyTitle><EmptyDescription>保存规则、开启托管和处理消息后，会在这里留下记录。</EmptyDescription></EmptyHeader></Empty>}</div>}
    </>}
    <footer className="xianyu-footer"><span><HardDrive aria-hidden="true" />{running ? '本机值守中，请保持店知与浏览器运行' : '托管已暂停，不会自动发送回复'}</span><span>最近检查：{time(status?.lastCheckedAt)}{status?.engineVersion && ` · 版本 ${status.engineVersion}`}</span></footer>
  </section>
}
