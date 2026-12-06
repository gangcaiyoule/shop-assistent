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
  const [, renderRuns] = useState(0)
  const [restoring, setRestoring] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  type Running = { id: string; conversationId?: string; messages: ChatMessage[]; accepted: boolean; submittedText: string; steeringBusy?: boolean; waitingAcceptance?: (accepted: boolean) => void }
  const runs = useRef(new Map<string, Running>())
  const selected = useRef<ChatSnapshot | null>(null)
  const viewVersion = useRef(0)
  const currentRun = () => [...runs.current.values()].find(run => run.conversationId === selected.current?.current?.id)
  const changed = () => renderRuns(value => value + 1)
  const transition = useRef(false)

  function accept(next: ChatSnapshot) {
    selected.current = next
    setSnapshot(next)
    setMessages(currentRun()?.messages ?? messagesOf(next))
    setHistoryError(null)
  }

  useEffect(() => {
    let mounted = true
    api.history().then((next) => { if (mounted) accept(next) })
      .catch((error) => { if (mounted) setHistoryError(failure(error, '对话恢复失败')) })
      .finally(() => { if (mounted) setRestoring(false) })
    return () => { mounted = false }
  }, [api])

  function publish(run: Running) {
    if (currentRun() === run) setMessages([...run.messages])
    changed()
  }
  function updateAnswer(id: string, update: (message: ChatMessage) => ChatMessage) {
    const run = runs.current.get(id)
    if (!run) return
    run.messages = run.messages.map(message => message.id === id ? update(message) : message)
    publish(run)
  }

  useEffect(() => api.onEvent((id, event) => {
    const run = runs.current.get(id)
    if (!run) return
    if (event.type === 'message_accepted') {
      if (run.accepted) return
      run.accepted = true
      run.waitingAcceptance?.(true)
      run.waitingAcceptance = undefined
      run.messages = run.messages.map(message => message.id === `question-${id}` ? { ...message, text: event.text ?? message.text, attachments: event.attachments, options: event.options ?? message.options } : message)
      if (currentRun() === run) {
        setDraft(current => current.trim() === run.submittedText.trim() ? '' : current)
        callbacksRef.current.onAccepted?.(id)
      }
      publish(run)
    } else if (event.type === 'conversation_started') {
      const wasVisible = currentRun() === run
      run.conversationId = event.conversation.id
      const previous = selected.current
      if (previous) {
        const next = { ...previous,
          current: wasVisible ? { ...event.conversation, turns: [] } : previous.current,
          conversations: [event.conversation, ...previous.conversations.filter(item => item.id !== event.conversation.id)],
        }
        selected.current = next
        setSnapshot(next)
      }
      publish(run)
    } else if (event.type === 'channel_recovery') {
      // The card may live on an earlier message of this run; otherwise it belongs to the current answer.
      const holder = run.messages.find(message => message.channelRecoveries?.some(card => card.id === event.card.id))?.id ?? id
      run.messages = run.messages.map(message => message.id === holder ? applyEvent(message, event) : message)
      publish(run)
    } else updateAnswer(id, message => applyEvent(message, event))
  }), [api])

  async function control(operation: () => Promise<ChatSnapshot | null>, clearDraft = false) {
    if (transition.current || [...runs.current.values()].some(run => !run.accepted)) return false
    transition.current = true
    viewVersion.current += 1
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

  async function send(message: string, context?: DataContext, options?: ChatSendOptions, attachments?: AttachmentRecord[],
    onAcceptance?: (accepted: boolean) => void, transport?: (id: string) => Promise<void>) {
    const hasInputs = !!context || !!options?.references?.length || !!options?.attachmentIds?.length
    const text = message.trim() || (hasInputs ? '请分析附上的图片、文件或数据。' : '')
    if (!text || currentRun() || transition.current || restoring || historyError || !snapshot) { onAcceptance?.(false); return false }
    const id = crypto.randomUUID()
    const run: Running = { id, conversationId: selected.current?.current?.id, messages: messagesOf(selected.current ?? snapshot), accepted: false, submittedText: message, waitingAcceptance: onAcceptance }
    runs.current.set(id, run)
    changed()
    setActionError(null)
    run.messages = [...run.messages,
      { id: `question-${id}`, role: 'user', text, context: context ? structuredClone(context) : undefined, options: options ? structuredClone(options) : undefined, attachments: attachments ? structuredClone(attachments) : undefined },
      { id, role: 'assistant', text: '', tools: [], pending: true, context, options },
    ]
    publish(run)
    let errorText: string | undefined
    try { await (transport ? transport(id) : api.send(id, text, context, options)) } catch (error) {
      errorText = failure(error, '执行失败')
      updateAnswer(id, (message) => ({ ...message, error: errorText }))
    } finally {
      run.waitingAcceptance?.(run.accepted)
      run.waitingAcceptance = undefined
      const visible = currentRun() === run
      const version = viewVersion.current
      try {
        const next = await api.history()
        runs.current.delete(id)
        changed()
        // A completion must not replace a newer navigation response.
        if (version === viewVersion.current && !transition.current) accept(next)
        if (visible && version === viewVersion.current && !run.accepted && errorText) { setActionError(errorText); setDraft(text) }
      } catch (error) {
        runs.current.delete(id)
        changed()
        if (visible && version === viewVersion.current) {
          setActionError(failure(error, '无法刷新对话记录，请重试。'))
          setMessages(run.messages.map(message => message.id === id ? { ...message, pending: false,
            tools: message.tools?.map(call => call.result === undefined ? { ...call, ok: false, result: { error: '调用已中断。' } } : call) } : message))
        }
      }
    }
    return run.accepted
  }

  async function cancel() {
    const run = currentRun()
    if (!run) return
    try { await api.cancel(run.id) } catch (error) { setActionError(failure(error, '无法停止回复')) }
  }

  async function steer(text: string, references?: ChatSendOptions['references']) {
    const run = currentRun()
    const version = viewVersion.current
    if (!text.trim() || run?.steeringBusy) return false
    setActionError(null)
    try {
      if (!run) {
        return await new Promise<boolean>(resolve => { void send(text, undefined, { references }, undefined, resolve) })
      }
      run.steeringBusy = true
      await api.steer(run.id, crypto.randomUUID(), text, references)
      return true
    } catch (error) {
      if (version === viewVersion.current) setActionError(failure(error, '引导消息未发送，请重试。'))
      return false
    } finally { if (run) run.steeringBusy = false }
  }

  const sending = Boolean(currentRun())
  const runningConversationIds = [...runs.current.values()].flatMap(run => run.conversationId ? [run.conversationId] : [])

  async function respondChannel(card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) {
    if (!snapshot?.current) return false
    const base = { conversationId: snapshot.current.id, cardId: card.id, responseId: crypto.randomUUID(), choice, note }
    setActionError(null)
    const run = currentRun()
    try {
      if (run) {
        if (run.steeringBusy) return false
        run.steeringBusy = true
        try { await api.respondChannel({ ...base, mode: 'steer', runId: run.id }) } finally { run.steeringBusy = false }
        return true
      }
      if (transition.current || restoring || historyError) return false
      return await send('处理渠道回复并继续原任务。', undefined, undefined, undefined, undefined,
        (runId) => api.respondChannel({ ...base, mode: 'followup', runId }))
    } catch (error) {
      setActionError(failure(error, '渠道回复未发送，请重试。'))
      return false
    }
  }

  const workspace = snapshot?.workspaces.find((item) => item.id === (snapshot.current?.workspaceId ?? snapshot.draftWorkspaceId))
  return {
    draft, setDraft, snapshot, workspace, messages, sending, runningConversationIds, restoring: restoring || [...runs.current.values()].some(run => !run.accepted), historyError, actionError,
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
