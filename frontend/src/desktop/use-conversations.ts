import { useEffect, useRef, useState } from 'react'
import type { ChatEvent, DesktopAPI, DesktopChat } from '../../../desktop/protocol'
import type { ChatSnapshot } from '../../../desktop/chat-contract'
import type { ChannelRecovery, ChannelResponse } from '../../../desktop/channel-recovery.mjs'
import { applyEvent as applyTurnEvent } from '../../../desktop/protocol'
import type { DataContext } from '../../../desktop/data-contract'
import type { ChatSendOptions } from '../../../desktop/context-contract'
import type { AttachmentRecord } from '../../../desktop/attachment-contract'
import { errorMessage } from '@/lib/errors'
import type { ChatMessage } from '@/lib/conversation'

declare global { interface Window { shopDesktop?: DesktopAPI } }

function messagesOf(snapshot: ChatSnapshot): ChatMessage[] {
  return (snapshot.current?.turns ?? []).flatMap<ChatMessage>((turn, index) => [
    { id: `question-${turn.runId ?? `${snapshot.current!.id}-${index}`}`, role: 'user', text: turn.question, context: turn.context, options: turn.options, attachments: turn.attachments },
    { id: turn.runId ?? `answer-${snapshot.current!.id}-${index}`, role: 'assistant', text: turn.answer, tools: turn.tools, error: turn.error, context: turn.context, charts: turn.charts, artifacts: turn.artifacts, parts: turn.parts, options: turn.options, steering: turn.steering, channelRecoveries: turn.channelRecoveries },
  ])
}
function failure(error: unknown, fallback: string) {
  return errorMessage(error, fallback).replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function useConversations(api: DesktopChat, callbacks: { onAccepted?: (runId: string) => void } = {}) {
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks
  const [draft, setDraft] = useState('')
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sending, setSending] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const active = useRef<string | null>(null)
  const transition = useRef(false)
  const acceptedRun = useRef<string | null>(null)
  const submittedText = useRef('')
  const steeringBusy = useRef(false)
  const waitingAcceptance = useRef<((accepted: boolean) => void) | null>(null)

  function accept(next: ChatSnapshot) {
    setSnapshot(next)
    setMessages(messagesOf(next))
    setHistoryError(null)
  }

  useEffect(() => {
    let mounted = true
    api.history().then((next) => { if (mounted) accept(next) })
      .catch((error) => { if (mounted) setHistoryError(failure(error, '对话恢复失败')) })
      .finally(() => { if (mounted) setRestoring(false) })
    return () => { mounted = false }
  }, [api])

  function updateAnswer(id: string, update: (message: ChatMessage) => ChatMessage) {
    setMessages((previous) => previous.map((message) => message.id === id ? update(message) : message))
  }

  useEffect(() => api.onEvent((id, event) => {
    if (active.current !== id) return
    if (event.type === 'message_accepted') {
      if (acceptedRun.current === id) return
      acceptedRun.current = id
      waitingAcceptance.current?.(true)
      waitingAcceptance.current = null
      setMessages((previous) => previous.map((message) => message.id === `question-${id}` ? { ...message, text: event.text ?? message.text, attachments: event.attachments, options: event.options ?? message.options } : message))
      setDraft((current) => current.trim() === submittedText.current.trim() ? '' : current)
      callbacksRef.current.onAccepted?.(id)
    } else if (event.type === 'conversation_started') {
      setSnapshot((previous) => previous ? {
        ...previous,
        current: { ...event.conversation, turns: [] },
        conversations: [event.conversation, ...previous.conversations.filter((item) => item.id !== event.conversation.id)],
      } : previous)
    } else if (event.type === 'channel_recovery') {
      setMessages((previous) => {
        const existing = previous.find((message) => message.channelRecoveries?.some((card) => card.id === event.card.id))
        return previous.map((message) => message.id === (existing?.id ?? id) ? applyEvent(message, event) : message)
      })
    } else updateAnswer(id, (message) => applyEvent(message, event))
  }), [api])

  async function control(operation: () => Promise<ChatSnapshot | null>, clearDraft = false) {
    if (active.current || transition.current) return false
    transition.current = true
    setRestoring(true)
    setActionError(null)
    try {
      const next = await operation()
      if (next) { accept(next); if (clearDraft) setDraft('') }
      return next !== null
    } catch (error) {
      setActionError(failure(error, '无法更新对话，请重试。'))
      return false
    } finally {
      transition.current = false
      setRestoring(false)
    }
  }

  async function send(message: string, context?: DataContext, options?: ChatSendOptions, attachments?: AttachmentRecord[], transport?: (id: string) => Promise<void>) {
    const hasInputs = !!context || !!options?.references?.length || !!options?.attachmentIds?.length
    const text = message.trim() || (hasInputs ? '请分析附上的图片、文件或数据。' : '')
    if (!text || active.current || transition.current || restoring || historyError || !snapshot) return false
    const id = crypto.randomUUID()
    active.current = id
    submittedText.current = message
    setSending(true)
    acceptedRun.current = null
    setActionError(null)
    setMessages((previous) => [...previous,
      { id: `question-${id}`, role: 'user', text, context: context ? structuredClone(context) : undefined, options: options ? structuredClone(options) : undefined, attachments: attachments ? structuredClone(attachments) : undefined },
      { id, role: 'assistant', text: '', tools: [], pending: true, context, options },
    ])
    let errorText: string | undefined
    try { await (transport ? transport(id) : api.send(id, text, context, options)) } catch (error) {
      errorText = failure(error, '执行失败')
      updateAnswer(id, (message) => ({ ...message, error: errorText }))
    } finally {
      const received = acceptedRun.current === id
      waitingAcceptance.current?.(received)
      waitingAcceptance.current = null
      try {
        const next = await api.history()
        accept(next)
        if (!received && errorText) { setActionError(errorText); setDraft(text) }
      } catch (error) {
        setActionError(failure(error, '无法刷新对话记录，请重试。'))
        updateAnswer(id, (message) => ({ ...message, pending: false, tools: message.tools?.map((call) => call.result === undefined ? { ...call, ok: false, result: { error: '调用已中断。' } } : call) }))
      }
      active.current = null
      setSending(false)
    }
    return acceptedRun.current === id
  }

  async function cancel() {
    if (!active.current) return
    try { await api.cancel(active.current) } catch (error) { setActionError(failure(error, '无法停止回复')) }
  }

  async function steer(text: string) {
    if (steeringBusy.current) return false
    steeringBusy.current = true
    setActionError(null)
    try {
      if (!active.current) {
        if (transition.current || restoring || historyError || !snapshot || !text.trim()) return false
        const accepted = new Promise<boolean>((resolve) => { waitingAcceptance.current = resolve })
        void send(text)
        return await accepted
      }
      await api.steer(active.current, crypto.randomUUID(), text)
      return true
    } catch (error) {
      setActionError(failure(error, '引导消息未发送，请重试。'))
      return false
    } finally { steeringBusy.current = false }
  }

  async function respondChannel(card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) {
    if (steeringBusy.current || !snapshot?.current) return false
    steeringBusy.current = true
    setActionError(null)
    const base = { conversationId: snapshot.current.id, cardId: card.id, responseId: crypto.randomUUID(), choice, note }
    try {
      if (active.current) {
        await api.respondChannel({ ...base, mode: 'steer', runId: active.current })
        return true
      }
      if (transition.current || restoring || historyError) return false
      const accepted = new Promise<boolean>((resolve) => { waitingAcceptance.current = resolve })
      void send('处理渠道回复并继续原任务。', undefined, undefined, undefined,
        (runId) => api.respondChannel({ ...base, mode: 'followup', runId }))
      return await accepted
    } catch (error) {
      setActionError(failure(error, '渠道回复未发送，请重试。'))
      return false
    } finally { steeringBusy.current = false }
  }

  const workspace = snapshot?.workspaces.find((item) => item.id === (snapshot.current?.workspaceId ?? snapshot.draftWorkspaceId))
  return {
    draft, setDraft, snapshot, workspace, messages, sending, restoring, historyError, actionError,
    isDraft: !snapshot?.current && !messages.length && !sending,
    send, cancel, steer, respondChannel,
    reset: () => control(() => api.reset(), true),
    open: (id: string) => control(() => api.openConversation(id), true),
    selectWorkspace: (id: string) => control(() => api.selectWorkspace(id)),
    pickWorkspace: () => control(() => api.pickWorkspace()),
    retryHistory: () => control(() => api.history()),
  }
}

function applyEvent(message: ChatMessage, event: ChatEvent): ChatMessage {
  const turn = {
    question: '', answer: message.text, finished: false,
    tools: (message.tools ?? []).map((call) => ({ ...call })),
    parts: message.parts?.map((part) => ({ ...part })),
    charts: [...(message.charts ?? [])],
    artifacts: [...(message.artifacts ?? [])],
    steering: message.steering?.map((entry) => ({ ...entry })),
    channelRecoveries: message.channelRecoveries?.map((card) => structuredClone(card)),
  }
  applyTurnEvent(turn, event)
  return { ...message, text: turn.answer, tools: turn.tools, parts: turn.parts, charts: turn.charts, artifacts: turn.artifacts, steering: turn.steering, channelRecoveries: turn.channelRecoveries }
}
