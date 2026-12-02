import { useEffect, useId, useRef, useState } from 'react'
import type { ChannelRecovery, ChannelResponse } from '../../../desktop/channel-recovery.mjs'
import type { DesktopResearch } from '../../../desktop/research-contract'
import { sourceLabels } from '../../../desktop/research-sources'
import { ArrowUpRight, CircleAlert, Pencil } from '@/components/icons'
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
function summary(state: ChannelRecovery['state']) {
  if (state === 'skipped') return '已跳过，先看其他来源'
  if (state === 'ready') return '已确认登录，助手继续原任务'
  return '已回复，助手继续处理其他来源'
}

export function ChannelLoginCard({ card, api, onRespond, disabled }: {
  card: ChannelRecovery
  api: DesktopResearch
  onRespond: (card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) => Promise<boolean>
  disabled?: boolean
}) {
  const label = sourceLabels[card.source]
  const [choice, setChoice] = useState<Choice>('check')
  const [note, setNote] = useState('')
  const [state, setState] = useState<ChannelRecovery['state']>(card.state)
  const [message, setMessage] = useState(card.message)
  const [opening, setOpening] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const mounted = useRef(true)
  const noteId = useId()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setState(card.state); setMessage(card.message) }, [card.state, card.message])

  async function openLogin() {
    if (busy.current || disabled) return
    busy.current = true
    setOpening(true); setError('')
    try { await api.login(card.source) }
    catch (failure) { if (mounted.current) setError(cleanError(failure)) }
    finally { busy.current = false; if (mounted.current) setOpening(false) }
  }
  async function submit() {
    if (busy.current || sending || disabled) return
    busy.current = true
    setSending(true); setError('')
    try { if (await onRespond(card, choice, note)) setNote('') }
    catch (failure) { if (mounted.current) setError(cleanError(failure)) }
    finally { busy.current = false; if (mounted.current) setSending(false) }
  }

  if (card.submitted) return <div className="channel-card-row" role="group" aria-label={`${label}登录卡片`} data-state={state}>
    <i aria-hidden="true" />
    <span className="channel-card-row-who">{label}</span>
    <span className="channel-card-row-text">· {summary(state)}</span>
  </div>

  const locked = Boolean(disabled || sending || opening)
  return <section className="channel-card" aria-label={`${label}登录卡片`} data-state={state}>
    <div className="channel-card-head">
      <span className="channel-card-badge" data-tone={tones[state]}><i aria-hidden="true" />{badgeLabels[state]}</span>
      <span className="channel-card-sep" aria-hidden="true">·</span>
      <span className="channel-card-channel">{label}</span>
    </div>
    <p className="channel-card-question">
      {question(state, label, message)}{' '}
      {state === 'not_configured'
        ? <ResearchConnection api={api} source={card.source} label={`连接${label}浏览器`} disabled={locked} />
        : <button type="button" className="channel-card-link" disabled={locked} onClick={() => void openLogin()}>
          {opening ? '正在打开…' : loginLabel(state, label)}<ArrowUpRight aria-hidden="true" />
        </button>}
    </p>
    <div className="channel-options" role="radiogroup" aria-label="选择渠道回复">
      <button type="button" role="radio" aria-checked={choice === 'check'} className="channel-option" disabled={locked} onClick={() => setChoice('check')}>
        <span className="channel-option-num" aria-hidden="true">1</span>我已登录，重新检查并继续
      </button>
      <button type="button" role="radio" aria-checked={choice === 'skip'} className="channel-option" disabled={locked} onClick={() => setChoice('skip')}>
        <span className="channel-option-num" aria-hidden="true">2</span>这次跳过{label}，先看其他来源
      </button>
    </div>
    <div className="channel-card-foot">
      <Pencil className="channel-card-pen" aria-hidden="true" />
      <input id={noteId} className="channel-card-note" aria-label="补充说明" value={note} maxLength={300} disabled={locked}
        placeholder="或补充一句说明（可选）" onChange={(event) => setNote(event.target.value)} />
      <button type="button" className="channel-card-send" disabled={locked} onClick={() => void submit()}>{sending ? '处理中…' : '发送'}</button>
    </div>
    {error && <p className="channel-card-alert" role="alert"><CircleAlert aria-hidden="true" />{error}</p>}
  </section>
}

function cleanError(error: unknown) {
  return (error instanceof Error ? error.message : '操作未完成，请重试。').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}
