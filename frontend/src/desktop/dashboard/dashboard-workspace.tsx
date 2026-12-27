import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, CircleAlert, Dashboard, Info, RefreshCw } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { errorMessage } from '@/lib/errors'
import type { DesktopData } from '../../../../desktop/data-contract'
import type {
  DashboardData, DashboardInventoryItem, DashboardRepeat, DashboardSnapshot,
} from '../../../../desktop/dashboard-contract'
import type { DesktopResearch, ResearchState, ResearchStatus } from '../../../../desktop/research-contract'
import { connectedResearchSources, sourceLabels, type ConnectedResearchSource } from '../../../../desktop/research-sources'
import { ResearchConnectionPopover } from '../research-connection'
import './dashboard-workspace.css'

export type DashboardWorkspaceProps = {
  data: DesktopData
  research?: DesktopResearch
  active: boolean
  headerActions?: ReactNode
  onOpenData: () => void
}

type ChannelTone = 'ready' | 'attention' | 'pending' | 'error'
type ChannelView = {
  source: ConnectedResearchSource
  name: string
  state: ResearchState
  stateLabel: string
  tone: ChannelTone
  action: string
  message?: string
}

const channelMeta: Record<ResearchState, { label: string; tone: ChannelTone; action: string }> = {
  ready: { label: '可用', tone: 'ready', action: '查看' },
  not_configured: { label: '待连接', tone: 'pending', action: '去连接' },
  unknown: { label: '登录状态待检查', tone: 'pending', action: '检查' },
  needs_login: { label: '需要登录', tone: 'attention', action: '去登录' },
  verification_required: { label: '需要验证', tone: 'attention', action: '去验证' },
  rate_limited: { label: '暂时限流', tone: 'attention', action: '查看' },
  unavailable: { label: '暂不可用', tone: 'error', action: '查看' },
}
const channelToneOrder: Record<ChannelTone, number> = { attention: 0, error: 0, pending: 1, ready: 2 }

const integerFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const amountFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const MATERIAL_VISUAL_TARGET_DAYS = 5
const SALES_PREVIEW_LIMIT = 8
const RANKING_PREVIEW_LIMIT = 5

function formatInteger(value: number) {
  return integerFormat.format(value)
}

function formatPercent(value: number | null, digits = 1) {
  return value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`
}

function formatMonthDay(date: string) {
  const [, month, day] = date.split('-')
  return `${Number(month)}月${Number(day)}日`
}

function localDateKey() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function formatQuantity(value: number, unit: string) {
  const wholeUnits = new Set(['个', '件', '杯', '份', '张', '只', '条', '包', '袋', '盒'])
  const amount = wholeUnits.has(unit) ? formatInteger(value) : value.toFixed(2)
  return unit ? `${amount} ${unit}` : amount
}

function formatDays(value: number | null) {
  return value === null ? '待估算' : `${value.toFixed(1)} 天`
}

function buildChannels(status: ResearchStatus | null): ChannelView[] {
  if (!status) return []
  return connectedResearchSources.flatMap((source) => {
    const channel = status.channels.find((entry) => entry.source === source)
    if (!channel) return []
    const meta = channelMeta[channel.state] ?? channelMeta.unknown
    return [{
      source,
      name: sourceLabels[source],
      state: channel.state,
      stateLabel: meta.label,
      tone: meta.tone,
      action: meta.action,
      message: channel.message,
    }]
  }).sort((left, right) => channelToneOrder[left.tone] - channelToneOrder[right.tone])
}

function ChangeLabel({ value }: { value: number | null }) {
  if (value === null) return <span className="dashboard-delta is-muted">暂无上周同日数据</span>
  if (Math.abs(value) < 0.05) return <span className="dashboard-delta is-muted">持平</span>
  const down = value < 0
  return <span className={`dashboard-delta ${down ? 'is-down' : 'is-up'} num`}>
    {down ? <ArrowDown size={10} aria-hidden="true" /> : <ArrowUp size={10} aria-hidden="true" />}
    {Math.abs(value).toFixed(1)}%
  </span>
}

function SparkBars({ recent, currentDown }: { recent: { date: string; value: number }[]; currentDown: boolean }) {
  const max = Math.max(...recent.map((point) => point.value), 1)
  const description = recent.map((point) => `${formatMonthDay(point.date)} ${amountFormat.format(point.value)} 元`).join('，')
  return <svg className="dashboard-spark" viewBox="0 0 82 30" role="img" aria-label={`近${recent.length}日实收：${description}`}>
    {recent.map((point, index) => {
      const height = Math.max(4, (point.value / max) * 28)
      const x = 1 + index * ((81 - 7) / Math.max(recent.length - 1, 1))
      const last = index === recent.length - 1
      const fill = last ? (currentDown ? 'var(--dashboard-down)' : 'var(--dashboard-blue)') : '#d5ccc4'
      return <rect key={point.date} x={x} y={30 - height} width="7" height={height} rx="2" fill={fill} />
    })}
  </svg>
}

function ChannelStateIcon({ tone }: { tone: ChannelTone }) {
  return <svg viewBox="0 0 16 16" aria-hidden="true">
    {tone === 'ready' ? <>
      <circle cx="8" cy="8" r="6.2" fill="#e5f2eb" />
      <path d="m5.1 8.2 1.85 1.85 3.9-4.05" fill="none" stroke="#1f7a4d" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
    </> : tone === 'pending' ? <>
      <circle cx="8" cy="8" r="6.2" fill="#f1eeeb" />
      <circle cx="8" cy="8" r="2.15" fill="#918881" />
    </> : tone === 'error' ? <>
      <circle cx="8" cy="8" r="6.2" fill="#f7e7e5" />
      <path d="m5.7 5.7 4.6 4.6M10.3 5.7l-4.6 4.6" fill="none" stroke="var(--destructive)" strokeWidth="1.45" strokeLinecap="round" />
    </> : <>
      <circle cx="8" cy="8" r="6.2" fill="#fbf1e8" />
      <path d="M8 4.8v3.8" fill="none" stroke="#95501f" strokeWidth="1.45" strokeLinecap="round" />
      <circle cx="8" cy="11.1" r=".78" fill="#95501f" />
    </>}
  </svg>
}

function DashboardChannelAction({ api, source, label, ariaLabel, quiet, onChanged }: {
  api: DesktopResearch
  source: ConnectedResearchSource
  label: string
  ariaLabel: string
  quiet: boolean
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <ResearchConnectionPopover api={api} open={open}
    onOpenChange={(next) => { setOpen(next); if (!next) onChanged() }}
    anchorRef={trigger} initialSource={source}>
    <PopoverTrigger asChild>
      <button ref={trigger} type="button" className={`dashboard-channel-action${quiet ? ' is-quiet' : ''}`} aria-label={ariaLabel}>
        {label}<ArrowRight size={10} aria-hidden="true" />
      </button>
    </PopoverTrigger>
  </ResearchConnectionPopover>
}

function DashboardChannels({ api, channels, loading, error, onRefresh }: {
  api?: DesktopResearch
  channels: ChannelView[]
  loading: boolean
  error: string | null
  onRefresh: () => void
}) {
  const ready = channels.filter((channel) => channel.tone === 'ready').length
  const needsAttention = channels.length - ready
  return <section className="dashboard-channels" aria-labelledby="dashboard-channels-title">
    <div className="dashboard-section-head">
      <div>
        <h2 id="dashboard-channels-title">调研渠道</h2>
        <p className="dashboard-section-sub">最近一次连接检测结果</p>
      </div>
      {api && <button type="button" className="dashboard-text-button" disabled={loading} onClick={onRefresh}>刷新状态</button>}
    </div>
    {error && <p className="dashboard-channel-error" role="alert"><CircleAlert size={13} aria-hidden="true" /><span>{error}</span></p>}
    {!api && <p className="dashboard-inline-empty">当前版本未提供调研渠道状态。</p>}
    {api && loading && channels.length === 0 && <div className="dashboard-channel-loading" role="status">
      <Skeleton className="dashboard-channel-skeleton" /><Skeleton className="dashboard-channel-skeleton" /><Skeleton className="dashboard-channel-skeleton" />
      <span className="sr-only">正在检查渠道状态</span>
    </div>}
    {channels.length > 0 && <div className="dashboard-channel-list" role="list" aria-label={`${channels.length} 个调研渠道，${ready} 个可用，${needsAttention} 个需要处理`}>
      {channels.map((channel) => <div className="dashboard-channel-row" role="listitem" key={channel.source} title={channel.message}>
        <span className={`dashboard-channel-state is-${channel.tone}`}><ChannelStateIcon tone={channel.tone} />{channel.stateLabel}</span>
        <span className="dashboard-channel-name">{channel.name}</span>
        {api && <DashboardChannelAction api={api} source={channel.source} label={channel.action} ariaLabel={`${channel.action}${channel.name}渠道`} quiet={channel.tone === 'ready'} onChanged={onRefresh} />}
      </div>)}
    </div>}
    {api && channels.length === 0 && !loading && !error && <p className="dashboard-inline-empty">暂时没有可显示的渠道。</p>}
    <p className="dashboard-channel-foot">
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.3" rx="1.8" /><path d="M5.4 7V5.1a2.6 2.6 0 0 1 5.2 0V7" /></svg>
      <span>各渠道独立检测，登录资料保存在本机</span>
    </p>
  </section>
}

function SalesRanking({ items }: { items: DashboardSnapshot['salesWindows'][number]['items'] }) {
  if (!items.length) return <p className="dashboard-inline-empty">这个时间范围内还没有商品销售记录。</p>
  const shown = items.slice(0, SALES_PREVIEW_LIMIT)
  const max = Math.max(...shown.map((item) => item.units), 1)
  return <div className="dashboard-ranking" role="list" aria-label="商品净销量排行">
    {shown.map((item, index) => {
      const width = Math.max(2, (item.units / max) * 100)
      return <div className={`dashboard-rank-row${index === 0 ? ' is-top' : ''}`} role="listitem" key={item.productId}>
        <span className="dashboard-rank-name" title={item.name}>{item.name}</span>
        <div className="dashboard-rank-track" aria-hidden="true"><span style={{ width: `${width}%` }} /></div>
        <span className="dashboard-rank-value num">{formatInteger(item.units)}</span>
      </div>
    })}
  </div>
}

function RepeatRanking({ repeat, expanded, onToggle }: { repeat: DashboardRepeat; expanded: boolean; onToggle: () => void }) {
  const maxRate = Math.max(...repeat.items.map((item) => item.rate), 1)
  const shown = expanded ? repeat.items : repeat.items.slice(0, RANKING_PREVIEW_LIMIT)
  return <>
    <div className="dashboard-repeat-head">
      <div className="dashboard-repeat-title">
        <h2 id="dashboard-repeat-title">商品复购率排行</h2>
        <span>{repeat.definition}</span>
        <span className="dashboard-sim-chip" title="演示工作簿没有会员标识，当前复购为确定性示意数据">示意</span>
      </div>
      {repeat.items.length > RANKING_PREVIEW_LIMIT && <button type="button" className="dashboard-text-button" aria-expanded={expanded} onClick={onToggle}>
        {expanded ? '收起' : `全部 ${repeat.items.length} 项`}<ArrowRight size={11} aria-hidden="true" />
      </button>}
    </div>
    {shown.length === 0 ? <p className="dashboard-inline-empty">暂无可用于生成复购示意排行的商品。</p> : <div className="dashboard-repeat-list" role="list" aria-label={expanded ? '全部商品复购率示意排行' : '商品复购率示意排行前五名'}>
      {shown.map((item, index) => <div className={`dashboard-repeat-row${index === 0 ? ' is-top' : ''}`} role="listitem" key={item.productId}>
        <span className="dashboard-repeat-rank num">{index + 1}</span>
        <span className="dashboard-repeat-name" title={item.name}>{item.name}</span>
        <div className="dashboard-repeat-track" aria-hidden="true"><span style={{ width: `${Math.max(2, (item.rate / maxRate) * 100)}%` }} /></div>
        <span className="dashboard-repeat-rate num">{formatPercent(item.rate)}</span>
        <span className="dashboard-repeat-sample">首购 {formatInteger(item.firstBuyers)} 人</span>
      </div>)}
    </div>}
    <div className="dashboard-repeat-note">
      <span>复购率 = 30天内再次购买同商品的会员数 ÷ 首购该商品的会员数</span>
      <span>按复购率从高到低</span>
    </div>
  </>
}

function MaterialRow({ item }: { item: DashboardInventoryItem }) {
  const width = item.daysRemaining === null ? 0 : Math.min(100, Math.max(3, (item.daysRemaining / MATERIAL_VISUAL_TARGET_DAYS) * 100))
  return <div className="dashboard-material-row">
    <div className="dashboard-material-line">
      <span className="dashboard-material-name" title={item.name}>{item.name}</span>
      <span className="dashboard-material-qty num">{formatQuantity(item.quantity, item.unit)}</span>
      <span className={`dashboard-material-days num${item.low ? ' is-low' : ''}`}>{formatDays(item.daysRemaining)}</span>
    </div>
    <div className="dashboard-material-track" aria-hidden="true"><span className={item.low ? 'is-low' : ''} style={{ width: `${width}%` }} /></div>
  </div>
}

function DashboardSnapshotView({ snapshot, research, channels, channelsLoading, channelsError, onRefreshChannels, notice, onRetry }: {
  snapshot: DashboardSnapshot
  research?: DesktopResearch
  channels: ChannelView[]
  channelsLoading: boolean
  channelsError: string | null
  onRefreshChannels: () => void
  notice: string | null
  onRetry: () => void
}) {
  const [salesDays, setSalesDays] = useState<7 | 30>(7)
  const [materialsExpanded, setMaterialsExpanded] = useState(false)
  const [repeatExpanded, setRepeatExpanded] = useState(false)
  const isToday = snapshot.dataAsOf === localDateKey()
  const dayLabel = isToday ? '今日' : '当日'
  const salesWindow = snapshot.salesWindows.find((window) => window.days === salesDays) ?? snapshot.salesWindows[0]
  const materials = snapshot.materials
  const shownMaterials = materialsExpanded ? materials.items : materials.items.slice(0, RANKING_PREVIEW_LIMIT)
  const availableChannels = channels.filter((channel) => channel.tone === 'ready').length
  const pendingChannels = channels.length - availableChannels
  const channelLabel = research
    ? (channels.length ? `${availableChannels}` : '—')
    : '—'
  const channelFooter = !research
    ? '渠道状态不可用'
    : channels.length
      ? pendingChannels > 0 ? `${pendingChannels} 个需要处理` : '全部渠道可用'
      : channelsLoading ? '正在检查渠道状态…' : channelsError ? '状态读取失败' : '暂无渠道状态'
  const repeat = snapshot.repeat

  return <div className="dashboard-content">
    {notice && <div className="dashboard-notice" role="alert">
      <CircleAlert size={15} aria-hidden="true" /><span>{notice}</span><button type="button" onClick={onRetry}>重试</button>
    </div>}

    <section className="dashboard-vitals" aria-label="经营摘要">
      <div className="dashboard-vital dashboard-vital-revenue">
        <div className="dashboard-vital-label">{dayLabel}实收</div>
        <div className="dashboard-vital-value num"><span className="dashboard-currency">¥</span>{amountFormat.format(snapshot.revenue.current)}</div>
        <div className="dashboard-vital-foot">
          <span>较上周同日 <ChangeLabel value={snapshot.revenue.changePercent} /></span>
          <SparkBars recent={snapshot.revenue.recent} currentDown={(snapshot.revenue.changePercent ?? 0) < 0} />
        </div>
      </div>

      <div className="dashboard-vital">
        <div className="dashboard-vital-label">全店复购率 <span className="dashboard-sim-chip" title="演示工作簿没有会员标识，当前复购为示意数据">示意</span></div>
        <div className="dashboard-vital-value num">{repeat.storeRate === null ? '—' : <>{repeat.storeRate.toFixed(1)}<span className="dashboard-unit dashboard-percent-sign">%</span></>}</div>
        <div className="dashboard-vital-foot"><span>会员 · 30天复购</span></div>
      </div>

      <div className="dashboard-vital">
        <div className="dashboard-vital-label">{dayLabel}净销量</div>
        <div className="dashboard-vital-value num">{formatInteger(snapshot.netUnits.current)}<span className="dashboard-unit">件</span></div>
        <div className="dashboard-vital-foot"><span>较上周同日 <ChangeLabel value={snapshot.netUnits.changePercent} /></span></div>
      </div>

      <div className="dashboard-vital">
        <div className="dashboard-vital-label">原材料余量</div>
        <div className="dashboard-vital-value num">{materials.lowCount}<span className="dashboard-unit">项</span></div>
        <div className={`dashboard-vital-foot${materials.lowCount > 0 ? ' is-caution' : ''}`}>
          <span>{materials.lowCount > 0 ? <><i className="dashboard-dot" aria-hidden="true" />预计可用不足 {materials.lowThresholdDays} 天</> : `没有预计可用不足 ${materials.lowThresholdDays} 天的原材料`}</span>
        </div>
      </div>

      <div className="dashboard-vital">
        <div className="dashboard-vital-label">调研渠道</div>
        <div className="dashboard-vital-value num">
          {research && channels.length > 0 ? <>{channelLabel}<span className="dashboard-slash">/</span><span className="dashboard-denom">{connectedResearchSources.length}</span><span className="dashboard-unit">可用</span></> : '—'}
        </div>
        <div className={`dashboard-vital-foot${channels.length > 0 && pendingChannels > 0 ? ' is-caution' : ''}`}>
          <span>{channelFooter}</span>
          {channels.length > 0 && <span className="dashboard-pips" aria-hidden="true">{channels.map((channel) => <i key={channel.source} className={`is-${channel.tone}`} />)}</span>}
        </div>
      </div>
    </section>

    <div className="dashboard-main-grid">
      <section className="dashboard-sales" aria-labelledby="dashboard-sales-title">
        <div className="dashboard-section-head">
          <div>
            <h2 id="dashboard-sales-title">商品销量</h2>
            <p className="dashboard-section-sub">近{salesDays}天 · 按净售出数量</p>
          </div>
          <div className="dashboard-segmented" role="group" aria-label="商品销量时间范围">
            <button type="button" className={salesDays === 7 ? 'is-selected' : ''} aria-pressed={salesDays === 7} onClick={() => setSalesDays(7)}>近7天</button>
            <button type="button" className={salesDays === 30 ? 'is-selected' : ''} aria-pressed={salesDays === 30} onClick={() => setSalesDays(30)}>近30天</button>
          </div>
        </div>
        <SalesRanking items={salesWindow?.items ?? []} />

        <section className="dashboard-repeat" aria-labelledby="dashboard-repeat-title">
          <RepeatRanking repeat={repeat} expanded={repeatExpanded} onToggle={() => setRepeatExpanded((value) => !value)} />
        </section>
      </section>

      <aside className="dashboard-side-column">
        <section className="dashboard-materials" aria-labelledby="dashboard-materials-title">
          <div className="dashboard-section-head">
            <div>
              <h2 id="dashboard-materials-title">原材料余量</h2>
              <p className="dashboard-section-sub">按预计可用天数从低到高</p>
            </div>
            {materials.items.length > RANKING_PREVIEW_LIMIT && <button type="button" className="dashboard-text-button" aria-expanded={materialsExpanded} onClick={() => setMaterialsExpanded((value) => !value)}>
              {materialsExpanded ? '收起' : `全部 ${materials.totalCount} 项`}<ArrowRight size={11} aria-hidden="true" />
            </button>}
          </div>
          {shownMaterials.length > 0 ? <div className="dashboard-material-list">{shownMaterials.map((item) => <MaterialRow key={item.materialId} item={item} />)}</div> : <p className="dashboard-inline-empty">库存日报里没有可识别的原材料。</p>}
          <p className="dashboard-materials-note"><Info size={12} aria-hidden="true" /><span>按近期日均耗用估算，未计入在途采购{materials.asOf !== snapshot.dataAsOf ? ` · 库存截至 ${formatMonthDay(materials.asOf)}` : ''}</span></p>
        </section>

        <DashboardChannels api={research} channels={channels} loading={channelsLoading} error={channelsError} onRefresh={onRefreshChannels} />
      </aside>
    </div>

    <footer className="dashboard-footer">
      <span title={`来自 ${snapshot.workbook.fileName}`}>数据来源：销售明细、日经营汇总、库存日报</span>
      <span className="dashboard-footer-note"><span className="dashboard-footer-tag">说明</span>复购为示意数据，不代表真实顾客行为</span>
    </footer>
  </div>
}

function DashboardLoading() {
  return <div className="dashboard-content dashboard-loading" aria-busy="true" aria-label="正在读取仪表盘">
    <Skeleton className="dashboard-skeleton dashboard-skeleton-band" />
    <div className="dashboard-main-grid">
      <div className="dashboard-skeleton-column">
        <Skeleton className="dashboard-skeleton dashboard-skeleton-title" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-repeat" />
      </div>
      <div className="dashboard-skeleton-column">
        <Skeleton className="dashboard-skeleton dashboard-skeleton-title" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-title dashboard-skeleton-gap" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
        <Skeleton className="dashboard-skeleton dashboard-skeleton-row" />
      </div>
    </div>
    <span className="sr-only" role="status">正在读取仪表盘数据</span>
  </div>
}

function DashboardNoticeState({ kind, title, description, details, actionLabel, onAction }: {
  kind: 'empty' | 'incompatible' | 'error'
  title: string
  description: string
  details?: string[]
  actionLabel: string
  onAction: () => void
}) {
  return <div className="dashboard-state">
    <span className={`dashboard-state-icon is-${kind}`}>{kind === 'incompatible' || kind === 'error' ? <CircleAlert size={24} aria-hidden="true" /> : <Dashboard size={24} aria-hidden="true" />}</span>
    <h1>{title}</h1>
    <p>{description}</p>
    {details && details.length > 0 && <p className="dashboard-missing">缺少：{details.join('、')}</p>}
    <Button type="button" variant="outline" onClick={onAction}>{actionLabel}<ArrowRight aria-hidden="true" /></Button>
  </div>
}

export function DashboardWorkspace({ data, research, active, headerActions, onOpenData }: DashboardWorkspaceProps) {
  const [snapshot, setSnapshot] = useState<DashboardData | null>(null)
  const [dataLoading, setDataLoading] = useState(true)
  const [dataError, setDataError] = useState<string | null>(null)
  const [researchStatus, setResearchStatus] = useState<ResearchStatus | null>(null)
  const [channelsLoading, setChannelsLoading] = useState(Boolean(research))
  const [channelsError, setChannelsError] = useState<string | null>(null)
  const dataRequest = useRef(0)
  const channelRequest = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)

  const loadDashboard = useCallback(async () => {
    const id = ++dataRequest.current
    setDataLoading(true)
    setDataError(null)
    try {
      const reply = await data.dashboard()
      if (id !== dataRequest.current) return
      if (reply.ok) {
        setSnapshot(reply.data)
        setDataError(null)
      } else {
        setDataError(reply.error.message)
      }
    } catch (failure) {
      if (id === dataRequest.current) setDataError(errorMessage(failure, '仪表盘数据读取失败，请重试。'))
    } finally {
      if (id === dataRequest.current) setDataLoading(false)
    }
  }, [data])

  const loadChannels = useCallback(async () => {
    if (!research) {
      setResearchStatus(null)
      setChannelsLoading(false)
      setChannelsError(null)
      return
    }
    const id = ++channelRequest.current
    setChannelsLoading(true)
    setChannelsError(null)
    try {
      const next = await research.status()
      if (id !== channelRequest.current) return
      setResearchStatus(next)
    } catch (failure) {
      if (id === channelRequest.current) setChannelsError(errorMessage(failure, '读取调研渠道状态失败，请重试。'))
    } finally {
      if (id === channelRequest.current) setChannelsLoading(false)
    }
  }, [research])

  useEffect(() => {
    if (!active) return
    scroll.current?.scrollTo({ top: 0 })
    void loadDashboard()
    if (research) void loadChannels()
    return () => {
      dataRequest.current += 1
      channelRequest.current += 1
    }
  }, [active, loadDashboard, loadChannels, research])

  const channels = useMemo(() => buildChannels(researchStatus), [researchStatus])
  const refreshing = dataLoading || (Boolean(research) && channelsLoading)
  const ready = snapshot?.state === 'ready' ? snapshot : null
  const cutoff = ready ? `数据截至 ${formatMonthDay(ready.dataAsOf)}闭店` : ''

  function refreshData() {
    void loadDashboard()
  }

  function refreshAll() {
    void loadDashboard()
    if (research) void loadChannels()
  }

  return <section className="dashboard-workspace" aria-label="仪表盘">
    <header className="dashboard-header">
      <div className="dashboard-header-title"><Dashboard size={17} aria-hidden="true" />仪表盘</div>
      <div className="dashboard-header-actions">
        {cutoff && <span className="dashboard-cutoff"><i aria-hidden="true" />{cutoff}</span>}
        <Button type="button" variant="ghost" size="icon-sm" className="dashboard-refresh" aria-label="刷新数据" title="刷新数据" disabled={refreshing} onClick={refreshAll}>
          <RefreshCw className={refreshing ? 'dashboard-spin' : ''} aria-hidden="true" />
        </Button>
        {headerActions && <><span className="dashboard-header-divider" aria-hidden="true" />{headerActions}</>}
      </div>
    </header>
    <div className="dashboard-scroll" ref={scroll}>
      {dataLoading && !snapshot
        ? <DashboardLoading />
        : dataError && !snapshot
          ? <DashboardNoticeState kind="error" title="仪表盘暂时读不出来" description={dataError} actionLabel="重试" onAction={refreshData} />
          : snapshot?.state === 'empty'
            ? <DashboardNoticeState kind="empty" title="还没有可汇总的经营数据" description={snapshot.message} actionLabel="前往经营数据" onAction={onOpenData} />
            : snapshot?.state === 'incompatible'
              ? <DashboardNoticeState kind="incompatible" title="这份工作簿还不能生成仪表盘" description={snapshot.message} details={snapshot.missing} actionLabel="前往经营数据" onAction={onOpenData} />
              : ready
                ? <DashboardSnapshotView key={`${ready.workbook.fileId}:${ready.dataAsOf}:${ready.workbook.revision ?? ''}`} snapshot={ready}
                    research={research} channels={channels} channelsLoading={channelsLoading} channelsError={channelsError}
                    onRefreshChannels={() => { void loadChannels() }} notice={dataError} onRetry={refreshAll} />
                : null}
    </div>
  </section>
}
