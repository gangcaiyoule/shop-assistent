import { useEffect, useId, useRef, useState } from 'react'
import type { ChannelRecovery, ChannelResponse } from '../../../desktop/channel-recovery.mjs'
import type { DesktopResearch } from '../../../desktop/research-contract'
import { sourceLabels } from '../../../desktop/research-sources'
import { ArrowUpRight, ChevronDown, ChevronUp, CircleAlert, Pencil } from '@/components/icons'
import { ResearchConnection } from './research-connection'

type Choice = Extract<ChannelResponse['choice'], 'check' | 'skip'>
type Tone = 'positive' | 'caution' | 'destructive' | 'muted'

const badgeLabels: Record<ChannelRecovery['state'], string> = {
  not_configured: '待连接', unknown: '登录待确认', ready: '已连接', needs_login: '待登录',
  verification_required: '待验证', rate_limited: '暂时限流', unavailable: '暂不可用', skipped: '已跳过',
}
const tones: Record<ChannelRecovery['state'], Tone> = {
  not_configured: 'muted', unknown: 'caution', ready: 'positive', needs_login: 'caution',
  verification_required: 'caution', rate_limited: 'caution', unavailable: 'destructive', skipped: 'muted',
}
/** One sentence, one decision. The question never repeats the badge word. */
function question(state: ChannelRecovery['state'], label: string, message: string) {
  if (state === 'ready') return `${label}已确认登录，可以继续原任务。`
  if (state === 'skipped') return `本次跳过${label}，先看其他来源。`
  if (state === 'not_configured') return `${label}还没有可用的专用浏览器。`
  if (state === 'verification_required') return `${label}这次要求完成一次安全验证。`
  if (state === 'rate_limited') return `${label}暂时限制了访问频率。`
  if (state === 'unavailable') return message
  return `这次没读到${label}，登录后我接着查。`
}
function loginLabel(state: ChannelRecovery['state'], label: string) {
  return state === 'verification_required' ? '去完成验证' : `打开${label}登录`
}
/** What a handled card leaves behind in the message flow. */
function summary(state: ChannelRecovery['state']) {
  if (state === 'skipped') return '已跳过，先看其他来源'
  if (state === 'ready') return '已确认登录，助手继续原任务'
  return '已回复，助手继续处理其他来源'
}

/**
 * The channel decision lives above the composer, not inside the transcript:
 * one panel, one channel at a time, one solid action.
 */
export function ChannelDock({ cards, api, onRespond, disabled }: {
  cards: ChannelRecovery[]
  api: DesktopResearch
  onRespond: (card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) => Promise<boolean>
  disabled?: boolean
}) {
  const [activeSource, setActiveSource] = useState(cards[0].source)
  const [expanded, setExpanded] = useState(true)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const signature = cards.map((card) => card.id).join('|')

  // A card that was answered disappears; a new one arrives expanded.
  useEffect(() => {
    if (!cards.some((card) => card.source === activeSource)) setActiveSource(cards[0].source)
    setExpanded(true)
  }, [signature])

  const active = cards.find((card) => card.source === activeSource) ?? cards[0]
  const label = sourceLabels[active.source]
  const pending = cards.length > 1 ? `${cards.length} 个渠道待处理` : '登录后继续'

  if (!expanded) return <button type="button" className="channel-dock is-collapsed" aria-expanded={false}
    aria-label={`展开${label}登录卡片`} disabled={disabled} onClick={() => setExpanded(true)}>
    <span className="channel-badge" data-tone={tones[active.state]}><i aria-hidden="true" />{badgeLabels[active.state]}</span>
    <span className="channel-sep" aria-hidden="true">·</span>
    <span className="channel-name">{label}</span>
    <span className="channel-collapsed-note">{pending}</span>
    <ChevronUp className="channel-icon" aria-hidden="true" />
  </button>

  return <section className="channel-dock" aria-label="待处理的调研渠道"
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !expanded) return
      event.stopPropagation()
      setExpanded(false)
    }}>
    <header className="channel-dock-head">
      {cards.length > 1
        ? <div className="channel-tabs" role="tablist" aria-label="待处理的渠道">
          {cards.map((card) => <button key={card.source} type="button" role="tab" className="channel-tab"
            aria-selected={card.source === active.source} data-tone={tones[card.state]}
            onClick={() => setActiveSource(card.source)}>
            <i aria-hidden="true" />{sourceLabels[card.source]}
          </button>)}
        </div>
        : <span className="channel-dock-status">
          <span className="channel-badge" data-tone={tones[active.state]}><i aria-hidden="true" />{badgeLabels[active.state]}</span>
          <span className="channel-sep" aria-hidden="true">·</span>
          <span className="channel-name">{label}</span>
        </span>}
      <button type="button" className="channel-icon-button" aria-label="收起登录卡片" disabled={disabled}
        onClick={() => setExpanded(false)}><ChevronDown /></button>
    </header>
    <div className="channel-dock-body" role="tabpanel" aria-label={`${label}登录卡片`}>
      <ChannelReply key={active.source} card={active} api={api} onRespond={onRespond} disabled={disabled}
        choice={choices[active.source] ?? 'check'} onChoice={(choice) => setChoices((previous) => ({ ...previous, [active.source]: choice }))}
        note={notes[active.source] ?? ''} onNote={(note) => setNotes((previous) => ({ ...previous, [active.source]: note }))} />
    </div>
  </section>
}

function ChannelReply({ card, api, onRespond, disabled, choice, onChoice, note, onNote }: {
  card: ChannelRecovery
  api: DesktopResearch
  onRespond: (card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) => Promise<boolean>
  disabled?: boolean
  choice: Choice
  onChoice: (choice: Choice) => void
  note: string
  onNote: (note: string) => void
}) {
  const label = sourceLabels[card.source]
  const [opening, setOpening] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [loginQrCode, setLoginQrCode] = useState<string>()
  const busy = useRef(false)
  const mounted = useRef(true)
  const noteId = useId()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const locked = Boolean(disabled || sending || opening)

  async function openLogin() {
    if (busy.current || disabled) return
    busy.current = true
    setOpening(true); setError('')
    try {
      const result = await api.login(card.source)
      if (mounted.current && card.source === 'xiaohongshu') setLoginQrCode(result.channels.find(channel => channel.source === 'xiaohongshu')?.loginQrCode)
    }
    catch (failure) { if (mounted.current) setError(cleanError(failure)) }
    finally { busy.current = false; if (mounted.current) setOpening(false) }
  }
  async function submit() {
    if (busy.current || sending || disabled) return
    busy.current = true
    setSending(true); setError('')
    try { if (await onRespond(card, choice, note)) onNote('') }
    catch (failure) { if (mounted.current) setError(cleanError(failure)) }
    finally { busy.current = false; if (mounted.current) setSending(false) }
  }

  return <>
    <p className="channel-question">
      {question(card.state, label, card.message)}{' '}
      {card.state === 'not_configured'
        ? <ResearchConnection api={api} source={card.source} label={`连接${label}浏览器`} disabled={locked} />
        : <button type="button" className="channel-link" disabled={locked} onClick={() => void openLogin()}>
          {opening ? '正在打开…' : loginLabel(card.state, label)}<ArrowUpRight aria-hidden="true" />
        </button>}
    </p>
    {card.source === 'xiaohongshu' && loginQrCode && <div className="flex items-center gap-3" role="group" aria-label="小红书扫码登录">
      <img src={loginQrCode} alt="使用小红书 App 扫码登录" width={144} height={144} className="max-w-full rounded-md" />
      <p className="research-note">请用小红书 App 扫码。完成后选择“我已登录”并发送；二维码失效可重新打开登录。</p>
    </div>}
    <div className="channel-options" role="radiogroup" aria-label="选择渠道回复">
      <button type="button" role="radio" aria-checked={choice === 'check'} className="channel-option" disabled={locked} onClick={() => onChoice('check')}>
        <span className="channel-option-num" aria-hidden="true">1</span>我已登录，重新检查并继续
      </button>
      <button type="button" role="radio" aria-checked={choice === 'skip'} className="channel-option" disabled={locked} onClick={() => onChoice('skip')}>
        <span className="channel-option-num" aria-hidden="true">2</span>这次跳过{label}，先看其他来源
      </button>
    </div>
    <div className="channel-foot">
      <Pencil className="channel-pen" aria-hidden="true" />
      <input id={noteId} className="channel-note" aria-label="补充说明" value={note} maxLength={300} disabled={locked}
        placeholder="或补充一句说明（可选）" onChange={(event) => onNote(event.target.value)} />
      <button type="button" className="channel-send" disabled={locked} onClick={() => void submit()}>{sending ? '处理中…' : '发送'}</button>
    </div>
    {error && <p className="channel-alert" role="alert"><CircleAlert aria-hidden="true" />{error}</p>}
  </>
}

/** A handled channel leaves one muted line where the decision used to be. */
export function ChannelTrace({ card }: { card: ChannelRecovery }) {
  return <p className="channel-trace" data-state={card.state}>
    <i aria-hidden="true" />
    <span className="channel-trace-name">{sourceLabels[card.source]}</span>
    <span>· {summary(card.state)}</span>
  </p>
}

function cleanError(error: unknown) {
  return (error instanceof Error ? error.message : '操作未完成，请重试。').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}
