import { useEffect, useRef, useState } from 'react'
import type { ChatEvent, DesktopAPI, DesktopChat, Turn } from '../../../desktop/protocol'
import type { ActiveChatRun, ChatSnapshot, ConversationSummary } from '../../../desktop/chat-contract'
import type { ChannelRecovery, ChannelResponse } from '../../../desktop/channel-recovery.mjs'
import type { UserQuestionAnswer } from '../../../desktop/user-question-contract.mjs'
import { applyEvent as applyTurnEvent } from '../../../desktop/protocol'
import type { DataContext } from '../../../desktop/data-contract'
import type { ChatSendOptions } from '../../../desktop/context-contract'
import type { AttachmentRecord } from '../../../desktop/attachment-contract'
import { errorMessage } from '@/lib/errors'
import type { ChatMessage } from '@/lib/conversation'

declare global { interface Window { shopDesktop?: DesktopAPI } }

function turnMessages(turn: Turn, id: string, pending = false): ChatMessage[] {
  return [
    { id: `question-${id}`, role: 'user', text: turn.question, context: turn.context, options: turn.options, attachments: turn.attachments },
    { id: turn.runId ?? `answer-${id}`, role: 'assistant', text: turn.answer, tools: turn.tools, error: turn.error, context: turn.context, charts: turn.charts, artifacts: turn.artifacts, parts: turn.parts, options: turn.options, steering: turn.steering, channelRecoveries: turn.channelRecoveries, userQuestions: turn.userQuestions, task: turn.task, pending },
  ]
}

function messagesOf(snapshot: ChatSnapshot) {
  const conversation = snapshot.current
  return conversation?.turns.flatMap((turn, index) => turnMessages(turn, turn.runId ?? `${conversation.id}-${index}`)) ?? []
}

function mergeConversationSummary(conversations: ConversationSummary[], summary: ConversationSummary) {
  const index = conversations.findIndex(item => item.id === summary.id)
  if (index < 0) return [summary, ...conversations]
  if (conversations[index].updatedAt > summary.updatedAt) return conversations
  const next = [...conversations]
  next[index] = summary
  return next
}

function withConversation(snapshot: ChatSnapshot, summary: ConversationSummary, turn?: Turn): ChatSnapshot {
  const previous = snapshot.conversations.find(item => item.id === summary.id)
  const stale = Boolean(previous && previous.updatedAt > summary.updatedAt)
  const latest = stale ? previous! : summary
  const conversations = stale ? snapshot.conversations : mergeConversationSummary(snapshot.conversations, summary)
  const current = snapshot.current
  if (!turn || current?.id !== summary.id) return { ...snapshot, conversations }
  const index = current.turns.findIndex(item => item.runId === turn.runId)
  const turns = [...current.turns]
  if (index < 0) turns.push(turn)
  else turns[index] = turn
  return { ...snapshot, conversations, current: { ...current, ...latest, turns: turns.slice(-50) } }
}

type FinishedRun = Extract<ChatEvent, { type: 'conversation_finished' }>
export type ConversationActionResult = { ok: true } | { ok: false; error: string }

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
  const [taskControlPending, setTaskControlPending] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  type Running = { id: string; conversationId?: string; messages: ChatMessage[]; accepted: boolean; submittedText?: string; observed?: { conversation: ConversationSummary; revision: number }; steeringBusy?: boolean; waitingAcceptance?: (accepted: boolean) => void }
  const runs = useRef(new Map<string, Running>())
  const selected = useRef<ChatSnapshot | null>(null)
  const viewVersion = useRef(0)
  const currentRun = () => [...runs.current.values()].find(run => run.conversationId === selected.current?.current?.id)
  const changed = () => renderRuns(value => value + 1)
  const transition = useRef(false)
  const snapshotReads = useRef(0)
  const bufferedEvents = useRef(new Map<string, { event: ChatEvent; revision: number }[]>())
  const completedRuns = useRef(new Map<string, FinishedRun>())

  // An IPC snapshot response can arrive after events posted while it was being read.
  async function duringSnapshot<T>(operation: () => Promise<T>) {
    snapshotReads.current += 1
    try { return await operation() } finally {
      snapshotReads.current -= 1
      if (snapshotReads.current === 0) {
        bufferedEvents.current.clear()
        completedRuns.current.clear()
      }
    }
  }

  function observe({ runId, revision, conversation, turn }: ActiveChatRun) {
    const existing = runs.current.get(runId)
    if (existing && (!existing.observed || existing.observed.revision >= revision)) return existing
    const run: Running = { ...existing, id: runId, conversationId: conversation.id, accepted: true,
      observed: { conversation, revision }, messages: turnMessages(turn, runId, true) }
    runs.current.set(runId, run)
    return run
  }

  function visibleMessages(next: ChatSnapshot) {
    const run = currentRun()
    const history = messagesOf(next)
    if (!run) return history
    if (!run.observed) return run.messages
    return [...history.filter(message => message.id !== run.id && message.id !== `question-${run.id}`), ...run.messages]
  }

  function accept(next: ChatSnapshot) {
    for (const finished of completedRuns.current.values()) next = withConversation(next, finished.conversation, finished.turn)
    for (const active of next.activeRuns ?? []) {
      if (!completedRuns.current.has(active.runId)) observe(active)
    }
    for (const run of runs.current.values()) {
      if (run.observed) next = withConversation(next, run.observed.conversation)
    }
    selected.current = next
    setSnapshot(next)
    setMessages(visibleMessages(next))
    setHistoryError(null)
    for (const [id, events] of bufferedEvents.current) {
      bufferedEvents.current.delete(id)
      for (const { event, revision } of events) {
        if (runs.current.has(id)) receiveEvent(id, event, revision)
      }
    }
  }

  useEffect(() => {
    let mounted = true
    void duringSnapshot(async () => {
      try {
        const next = await api.history()
        if (mounted) accept(next)
      } catch (error) {
        if (mounted) setHistoryError(failure(error, '对话恢复失败'))
      } finally {
        if (mounted) setRestoring(false)
      }
    })
    return () => { mounted = false }
  }, [api])

  function publish(run: Running) {
    if (selected.current && currentRun() === run) setMessages([...visibleMessages(selected.current)])
    changed()
  }
  function updateAnswer(id: string, update: (message: ChatMessage) => ChatMessage) {
    const run = runs.current.get(id)
    if (!run) return
    run.messages = run.messages.map(message => message.id === id ? update(message) : message)
    publish(run)
  }

  function receiveEvent(id: string, event: ChatEvent, revision?: number) {
    const run = runs.current.get(id)
    if (event.type === 'conversation_finished') {
      // Locally submitted runs still use the send response to settle their UI.
      if (run && !run.observed) return
      if (snapshotReads.current) completedRuns.current.set(id, event)
      bufferedEvents.current.delete(id)
      runs.current.delete(id)
      const previous = selected.current
      if (previous) {
        const next = withConversation(previous, event.conversation, event.turn)
        selected.current = next
        setSnapshot(next)
        if (next.current?.id === event.conversation.id) setMessages(visibleMessages(next))
      }
      changed()
      return
    }
    if (!run) {
      if (event.type === 'conversation_started' && event.turn && revision !== undefined) {
        const observed = observe({ runId: id, revision, conversation: event.conversation, turn: event.turn })
        if (selected.current) {
          const next = withConversation(selected.current, event.conversation)
          selected.current = next
          setSnapshot(next)
        }
        publish(observed)
      } else if (revision !== undefined && snapshotReads.current && !completedRuns.current.has(id)) {
        const buffered = bufferedEvents.current.get(id) ?? []
        buffered.push({ event, revision })
        bufferedEvents.current.set(id, buffered)
      }
      return
    }
    if (run.observed && revision !== undefined) {
      if (revision <= run.observed.revision) return
      run.observed.revision = revision
    }
    if (event.type === 'message_accepted') {
      if (run.accepted) return
      run.accepted = true
      run.waitingAcceptance?.(true)
      run.waitingAcceptance = undefined
      run.messages = run.messages.map(message => message.id === `question-${id}` ? { ...message, text: event.text ?? message.text, attachments: event.attachments, options: event.options ?? message.options } : message)
      if (currentRun() === run) {
        setDraft(current => current.trim() === run.submittedText?.trim() ? '' : current)
        callbacksRef.current.onAccepted?.(id)
      }
      publish(run)
    } else if (event.type === 'conversation_started') {
      const wasVisible = currentRun() === run
      run.conversationId = event.conversation.id
      if (event.turn?.task) run.messages = run.messages.map(item => item.id === id ? { ...item, task: event.turn?.task } : item)
      const previous = selected.current
      if (previous) {
        const conversations = previous.conversations.some(item => item.id === event.conversation.id)
          ? previous.conversations.map(item => item.id === event.conversation.id ? event.conversation : item)
          : [event.conversation, ...previous.conversations]
        const next = { ...previous,
          current: wasVisible ? { ...event.conversation, turns: [] } : previous.current,
          conversations,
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
  }

  useEffect(() => api.onEvent(receiveEvent), [api])

  async function control(operation: () => Promise<ChatSnapshot | null>, clearDraft = false) {
    if (transition.current || [...runs.current.values()].some(run => !run.accepted)) return false
    transition.current = true
    viewVersion.current += 1
    setRestoring(true)
    setActionError(null)
    try {
      return await duringSnapshot(async () => {
        const next = await operation()
        if (next) { accept(next); if (clearDraft) setDraft('') }
        return next !== null
      })
    } catch (error) {
      setActionError(failure(error, '无法更新对话，请重试。'))
      return false
    } finally {
      transition.current = false
      setRestoring(false)
    }
  }

  async function mutate(operation: () => Promise<ChatSnapshot>, fallback: string): Promise<ConversationActionResult> {
    try {
      const next = await duringSnapshot(operation)
      accept(next)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: failure(error, fallback) }
    }
  }

  function renameConversation(id: string, title: string) {
    return mutate(() => api.renameConversation(id, title), '无法重命名对话，请重试。')
  }

  async function deleteConversation(id: string) {
    const wasCurrent = selected.current?.current?.id === id
    const result = await mutate(() => api.deleteConversation(id), '无法删除对话，请重试。')
    if (result.ok && wasCurrent) setDraft('')
    return result
  }

  function reorderConversations(workspaceId: string, conversationIds: string[]) {
    return mutate(() => api.reorderConversations(workspaceId, conversationIds), '无法保存会话排序，请重试。')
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
        await duringSnapshot(async () => {
          const next = await api.history()
          runs.current.delete(id)
          changed()
          // A completion must not replace a newer navigation response.
          if (version === viewVersion.current && !transition.current) accept(next)
          if (visible && version === viewVersion.current && !run.accepted && errorText) { setActionError(errorText); setDraft(text) }
        })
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

  async function taskControl(action: 'pause' | 'resume' | 'cancelPaused') {
    const run = currentRun()
    const current = selected.current?.current
    const task = current?.turns.at(-1)?.task
    if (taskControlPending) return
    let operation: (() => Promise<void>) | undefined
    if (action === 'pause' && run && api.pause) operation = () => api.pause!(run.id)
    if (action !== 'pause' && current && task?.state === 'paused' && api[action]) {
      operation = () => api[action]!(current.id, task.id)
    }
    if (!operation) return
    setTaskControlPending(true)
    setActionError(null)
    try { await operation() }
    catch (error) { setActionError(failure(error, '无法更新调研任务。')) }
    finally { setTaskControlPending(false) }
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

  const running = currentRun()
  const sending = Boolean(running)
  const task = running?.messages.find(message => message.id === running.id)?.task ?? snapshot?.current?.turns.at(-1)?.task
  const paused = !sending && task?.state === 'paused' && !!api.resume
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

  async function answerQuestion(runId: string, cardId: string, answers: UserQuestionAnswer[]) {
    setActionError(null)
    try {
      await api.answerQuestion({ runId, cardId, answers })
      return true
    } catch (error) {
      setActionError(failure(error, '回答未发送，请重试。'))
      return false
    }
  }

  const workspace = snapshot?.workspaces.find((item) => item.id === (snapshot.current?.workspaceId ?? snapshot.draftWorkspaceId))
  return {
    draft, setDraft, snapshot, workspace, messages, sending, runningConversationIds, restoring: restoring || [...runs.current.values()].some(run => !run.accepted), historyError, actionError,
    isDraft: !snapshot?.current && !messages.length && !sending,
    send, cancel, steer, respondChannel, answerQuestion, taskControl, taskControlPending, paused,
    pausing: sending && task?.state === 'pausing',
    cancelling: sending && task?.state === 'cancelling',
    canPause: sending && !!api.pause && task?.state === 'running' && !!task.canPause,
    reset: () => control(() => api.reset(), true),
    open: (id: string) => control(() => api.openConversation(id), true),
    renameConversation, deleteConversation, reorderConversations,
    selectWorkspace: (id: string) => control(() => api.selectWorkspace(id)),
    pickWorkspace: () => control(() => api.pickWorkspace()),
    retryHistory: () => control(() => api.history()),
  }
}

function applyEvent(message: ChatMessage, event: ChatEvent): ChatMessage {
  const turn = {
    question: '', answer: message.text, finished: false, task: message.task,
    tools: (message.tools ?? []).map((call) => ({ ...call })),
    parts: message.parts?.map((part) => ({ ...part })),
    charts: [...(message.charts ?? [])],
    artifacts: [...(message.artifacts ?? [])],
    steering: message.steering?.map((entry) => ({ ...entry })),
    channelRecoveries: message.channelRecoveries?.map((card) => structuredClone(card)),
    userQuestions: message.userQuestions?.map((card) => structuredClone(card)),
  }
  applyTurnEvent(turn, event)
  return { ...message, text: turn.answer, task: turn.task, tools: turn.tools, parts: turn.parts, charts: turn.charts, artifacts: turn.artifacts, steering: turn.steering, channelRecoveries: turn.channelRecoveries, userQuestions: turn.userQuestions }
}
