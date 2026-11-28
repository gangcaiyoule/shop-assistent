import { useEffect, useRef, useState } from 'react'
import type { ChatEvent, DesktopAPI, DesktopChat } from '../../../desktop/protocol'
import type { DataContext } from '../../../desktop/data-contract'
import { errorMessage } from '@/lib/errors'
import type { ChatMessage } from '@/lib/conversation'

declare global {
  interface Window { shopDesktop?: DesktopAPI }
}

export function useDesktopChat(api: DesktopChat) {
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sending, setSending] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const active = useRef<string | null>(null)

  useEffect(() => {
    let mounted = true
    api.history().then((turns) => {
      if (!mounted) return
      setMessages(turns.flatMap<ChatMessage>((turn, index) => [
        { id: `saved-question-${index}`, role: 'user', text: turn.question, context: turn.context },
        { id: `saved-answer-${index}`, role: 'assistant', text: turn.answer, tools: turn.tools, error: turn.error, context: turn.context, charts: turn.charts },
      ]))
      setHistoryError(null)
    }).catch((error) => {
      if (mounted) setHistoryError(errorMessage(error, '对话恢复失败'))
    }).finally(() => {
      if (mounted) setRestoring(false)
    })
    return () => { mounted = false }
  }, [api, restoreAttempt])

  function updateAnswer(id: string, update: (message: ChatMessage) => ChatMessage) {
    setMessages((previous) => previous.map((message) => message.id === id ? update(message) : message))
  }

  useEffect(() => api.onEvent((id, event) => {
    if (active.current === id) updateAnswer(id, (message) => applyEvent(message, event))
  }), [api])

  async function send(message: string, context?: DataContext) {
    const text = message.trim()
    if (!text || active.current || restoring || historyError) return
    const id = crypto.randomUUID()
    active.current = id
    setSending(true)
    setDraft('')
    setMessages((previous) => [...previous,
      { id: `question-${id}`, role: 'user', text, context },
      { id, role: 'assistant', text: '', tools: [], pending: true, context },
    ])
    try {
      await api.send(id, text, context)
    } catch (error) {
      updateAnswer(id, (message) => ({ ...message, error: errorMessage(error, '分析失败').replace(/^Error invoking remote method '[^']+': Error: /, '') }))
    } finally {
      active.current = null
      setSending(false)
      updateAnswer(id, (message) => ({
        ...message,
        pending: false,
        tools: message.tools?.map((call) => call.result === undefined ? { ...call, ok: false, result: { error: '调用已中断。' } } : call),
      }))
    }
  }

  async function reset() {
    if (active.current || restoring) return
    setRestoring(true)
    try {
      await api.reset()
      setMessages([])
      setDraft('')
      setHistoryError(null)
    } catch (error) {
      setHistoryError(errorMessage(error, '无法开始新对话'))
    } finally {
      setRestoring(false)
    }
  }

  async function cancel() {
    if (!active.current) return
    const id = active.current
    try {
      await api.cancel(id)
    } catch (error) {
      updateAnswer(id, (message) => ({ ...message, error: errorMessage(error, '无法停止回复') }))
    }
  }

  function retryHistory() {
    setRestoring(true)
    setRestoreAttempt((previous) => previous + 1)
  }

  return { draft, setDraft, messages, sending, restoring, historyError, send, reset, retryHistory, cancel }
}

function applyEvent(message: ChatMessage, event: ChatEvent): ChatMessage {
  if (event.type === 'assistant_delta') return { ...message, text: message.text + event.text }
  if (event.type === 'chart_ready') return { ...message, charts: [...(message.charts ?? []), event.chart] }
  const { type: _type, ...call } = event
  const tools = [...(message.tools ?? [])]
  const index = tools.findIndex((item) => item.call_id === call.call_id)
  if (index === -1) tools.push(call)
  else tools[index] = call
  return { ...message, tools }
}
