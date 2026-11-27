import { useEffect, useRef, useState } from 'react'
import { errorMessage, postJSON, readJSON } from '@/lib/api'
import { readConversationStream, rememberConversation, type ChatMessage, type Conversation, type ConversationRef, type StreamEvent } from '@/lib/conversation'

export const starterQuestion = '冰拿铁最近销量下降了，帮我看看原因？'

export function useConversation(initial: ConversationRef | null) {
  const [draft, setDraft] = useState(starterQuestion)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sending, setSending] = useState(false)
  const [restoring, setRestoring] = useState(initial !== null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const [canReset, setCanReset] = useState(initial !== null)
  const nextID = useRef(1)
  const conversationID = useRef(initial?.id ?? null)
  const activeRequest = useRef<AbortController | null>(null)
  const historyRequest = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!initial || conversationID.current !== initial.id) return
    const controller = new AbortController()
    historyRequest.current = controller
    fetch(`/api/conversations/${encodeURIComponent(initial.id)}`, { signal: controller.signal })
      .then((response) => response.status === 404 ? null : readJSON<Conversation>(response))
      .then((history) => {
        if (controller.signal.aborted) return
        if (!history || history.scenario_id !== initial.scenario_id) {
          conversationID.current = null
          rememberConversation(null)
          setCanReset(false)
          return
        }
        setMessages(history.turns.flatMap<ChatMessage>((turn, index) => [
          { id: `saved-question-${index}`, role: 'user', text: turn.question },
          {
            id: `saved-answer-${index}`, role: 'assistant', text: turn.answer, tools: turn.tools,
            error: turn.error ?? (turn.finished ? undefined : '上次分析尚未完成，可以重新发起。'),
          },
        ]))
        if (history.turns.length > 0) setDraft('')
      })
      .catch((error) => {
        if (!controller.signal.aborted) setHistoryError(errorMessage(error, '对话恢复失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          historyRequest.current = null
          setRestoring(false)
        }
      })
    return () => controller.abort()
  }, [initial, restoreAttempt])

  useEffect(() => () => activeRequest.current?.abort(), [])

  function reset() {
    activeRequest.current?.abort()
    historyRequest.current?.abort()
    activeRequest.current = null
    historyRequest.current = null
    conversationID.current = null
    rememberConversation(null)
    setMessages([])
    setDraft(starterQuestion)
    setSending(false)
    setRestoring(false)
    setHistoryError(null)
    setCanReset(false)
  }

  function retryHistory() {
    setHistoryError(null)
    setRestoring(true)
    setRestoreAttempt((previous) => previous + 1)
  }

  async function send(scenarioID: string, question: string) {
    const text = question.trim()
    if (!text || restoring || historyError || activeRequest.current) return

    const controller = new AbortController()
    activeRequest.current = controller
    const turn = nextID.current++
    const answerID = `answer-${turn}`
    setMessages((previous) => [...previous,
      { id: `question-${turn}`, role: 'user', text },
      { id: answerID, role: 'assistant', text: '', tools: [], pending: true },
    ])
    setDraft('')
    setSending(true)
    setCanReset(true)

    function updateAnswer(update: (message: ChatMessage) => ChatMessage) {
      setMessages((previous) => previous.map((message) => message.id === answerID ? update(message) : message))
    }

    try {
      let id = conversationID.current
      if (!id) {
        const created = await fetch('/api/conversations', postJSON({ scenario_id: scenarioID }, controller.signal))
          .then(readJSON<ConversationRef>)
        if (controller.signal.aborted) return
        id = created.id
        conversationID.current = id
        rememberConversation({ id, scenario_id: created.scenario_id })
      }

      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}/messages`, postJSON({ message: text }, controller.signal))
      if (!response.ok) await readJSON(response)
      let finished = false
      await readConversationStream(response, (event) => {
        if (controller.signal.aborted) return
        if (event.type === 'done') finished = true
        else updateAnswer((message) => applyStreamEvent(message, event))
      })
      if (!finished) updateAnswer((message) => ({ ...message, error: message.error ?? '连接中断，请重试。' }))
    } catch (error) {
      if (!controller.signal.aborted) {
        updateAnswer((message) => ({ ...message, error: errorMessage(error, '分析失败，请重试。') }))
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null
        setSending(false)
      }
      if (!controller.signal.aborted) {
        updateAnswer((message) => ({
          ...message,
          pending: false,
          tools: message.tools?.map((call) => call.result === undefined
            ? { ...call, ok: false, result: { error: '调用已中断' } }
            : call),
        }))
      }
    }
  }

  return { draft, setDraft, messages, sending, restoring, historyError, canReset, retryHistory, send, reset }
}

function applyStreamEvent(message: ChatMessage, event: Exclude<StreamEvent, { type: 'done' }>): ChatMessage {
  switch (event.type) {
    case 'assistant_delta':
      return { ...message, text: message.text + event.text }
    case 'tool_start':
    case 'tool_result': {
      const { type, ...call } = event
      const tools = [...(message.tools ?? [])]
      const index = tools.findIndex((entry) => entry.call_id === call.call_id)
      if (index < 0) tools.push(call)
      else if (type === 'tool_result') tools[index] = call
      return { ...message, tools }
    }
    case 'error':
      return { ...message, error: event.message || '分析失败，请重试。' }
  }
}
