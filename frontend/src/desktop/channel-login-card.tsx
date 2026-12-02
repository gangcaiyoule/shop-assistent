import { useEffect, useId, useRef, useState } from 'react'
import type { ChannelRecovery, ChannelResponse } from '../../../desktop/channel-recovery.mjs'
import type { DesktopResearch } from '../../../desktop/research-contract'
import { sourceLabels } from '../../../desktop/research-sources'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { ResearchConnection } from './research-connection'

export function ChannelLoginCard({ card, api, onRespond, disabled }: {
  card: ChannelRecovery
  api: DesktopResearch
  onRespond: (card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) => Promise<boolean>
  disabled?: boolean
}) {
  const label = sourceLabels[card.source]
  const [choice, setChoice] = useState<ChannelResponse['choice']>('check')
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [state, setState] = useState(card.state)
  const [message, setMessage] = useState(card.message)
  const [checking, setChecking] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const armed = useRef(false)
  const attempts = useRef(0)
  const lastCheck = useRef(0)
  const noteId = useId()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setState(card.state); setMessage(card.message) }, [card.state, card.message])

  async function inspect() {
    if (busy.current || card.submitted) return
    busy.current = true
    setChecking(true); setError('')
    try {
      const status = await api.check(card.source)
      const channel = status.channels.find((entry) => entry.source === card.source)
      if (mounted.current && channel) { setState(channel.state); setMessage(channel.message) }
      if (channel?.state === 'ready') armed.current = false
    } catch (failure) {
      if (mounted.current) { setState((previous) => previous === 'not_configured' ? previous : 'unknown'); setMessage('暂时无法确认登录状态，请检查浏览器或稍后重试。'); setError(cleanError(failure)) }
    } finally { busy.current = false; if (mounted.current) setChecking(false) }
  }
  useEffect(() => {
    const onFocus = () => {
      if (!armed.current || attempts.current >= 3 || Date.now() - lastCheck.current < 5000) return
      attempts.current++; lastCheck.current = Date.now()
      void inspect()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [api, card.source, card.submitted])

  async function openLogin() {
    if (busy.current) return
    busy.current = true; setError('')
    armed.current = true; attempts.current = 0
    try { await api.login(card.source) }
    catch (failure) { if (mounted.current) setError(cleanError(failure)) }
    finally { busy.current = false }
  }
  async function submit() {
    if (sending || checking || busy.current) return
    setSending(true); setError('')
    try { if (await onRespond(card, choice, note)) setNote('') }
    catch (failure) { setError(cleanError(failure)) }
    finally { if (mounted.current) setSending(false) }
  }
  const title = state === 'ready' ? `${label}已确认登录` : state === 'verification_required' ? `${label}需要安全验证`
    : state === 'not_configured' ? `${label}需要连接浏览器` : state === 'skipped' ? `本次已跳过${label}` : state === 'needs_login' ? `${label}需要登录` : `${label}登录待确认`
  return <Card className="channel-login-card" aria-label={`${label}登录卡片`}>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{state === 'ready' ? '发送检查结果，让助手继续原任务。' : '助手可继续处理原任务允许的其他来源。'}</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      <p role="status">{checking ? '正在检查登录状态…' : message}</p>
      {card.responseId && !card.submitted && <p className="text-sm text-muted-foreground">上次回复已发送，仍可继续处理登录后再次发送。</p>}
      {card.submitted ? <p className="text-muted-foreground">回复已发送给助手，接入状态见对话中的引导消息。</p> : <>
        <div className="flex flex-wrap gap-2">
          {state !== 'ready' && <Button type="button" variant="outline" size="sm" disabled={disabled || sending || checking} onClick={() => void openLogin()}>打开{label}登录</Button>}
          <Button type="button" variant="ghost" size="sm" disabled={disabled || sending || checking} onClick={() => void inspect()}>{state === 'ready' ? '重新检查' : '检查状态'}</Button>
          {state === 'not_configured' && <ResearchConnection api={api} source={card.source} label="连接设置" disabled={disabled || sending} />}
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={choice} onValueChange={(value) => { if (value) setChoice(value as ChannelResponse['choice']) }} disabled={disabled || sending || checking} className="channel-response-options" aria-label="选择渠道回复">
          <ToggleGroupItem value="check">我已登录，请检查</ToggleGroupItem>
          <ToggleGroupItem value="skip">这次跳过</ToggleGroupItem>
          <ToggleGroupItem value="note">补充说明</ToggleGroupItem>
        </ToggleGroup>
        {(choice === 'note' || showNote) ? <FieldGroup><Field>
          <FieldLabel htmlFor={noteId}>补充说明{choice !== 'note' && '（可选）'}</FieldLabel>
          <Textarea id={noteId} value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} rows={2} disabled={disabled || sending} placeholder="例如：浏览器仍要求验证码" />
        </Field></FieldGroup> : <Button type="button" variant="link" size="sm" className="self-start" disabled={disabled || sending} onClick={() => setShowNote(true)}>添加说明（可选）</Button>}
      </>}
      {error && <p role="alert">{error}</p>}
    </CardContent>
    {!card.submitted && <CardFooter className="flex flex-wrap justify-between gap-2">
      <span className="text-sm text-muted-foreground">点击发送后才会通知助手。</span>
      <Button type="button" size="sm" disabled={disabled || sending || checking || (choice === 'note' && !note.trim())} onClick={() => void submit()}>{sending ? '处理中…' : '发送'}</Button>
    </CardFooter>}
  </Card>
}

function cleanError(error: unknown) {
  return (error instanceof Error ? error.message : '操作未完成，请重试。').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}
