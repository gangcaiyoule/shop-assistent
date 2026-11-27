export type ToolCall = { call_id: string; tool: string; input: unknown; result?: unknown; ok?: boolean }

export type Conversation = {
  id: string
  scenario_id: string
  turns: { question: string; answer: string; tools: ToolCall[]; error?: string; finished: boolean }[]
}

export type ConversationRef = Pick<Conversation, 'id' | 'scenario_id'>

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools?: ToolCall[]
  error?: string
  pending?: boolean
}

export type StreamEvent = { type: 'assistant_delta'; text: string }
  | ({ type: 'tool_start' | 'tool_result' } & ToolCall)
  | { type: 'error'; message: string }
  | { type: 'done' }

const activeConversationKey = 'shop-assistent:active-conversation'

export function readActiveConversation(): ConversationRef | null {
  try {
    const saved = sessionStorage.getItem(activeConversationKey)
    if (!saved) return null
    const value = JSON.parse(saved) as Partial<ConversationRef> | null
    if (typeof value?.id === 'string' && typeof value.scenario_id === 'string' && value.id && value.scenario_id) {
      return { id: value.id, scenario_id: value.scenario_id }
    }
  } catch {
    // The conversation remains usable in the current page if storage is unavailable.
  }
  return null
}

export function rememberConversation(value: ConversationRef | null) {
  try {
    if (value) sessionStorage.setItem(activeConversationKey, JSON.stringify(value))
    else sessionStorage.removeItem(activeConversationKey)
  } catch {
    // The active ID remains in memory for this page.
  }
}

export async function readConversationStream(response: Response, onEvent: (event: StreamEvent) => void) {
  if (!response.body) throw new Error('浏览器未收到流式回复')

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break

      buffer += value
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        const data = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n')
        if (data) onEvent(JSON.parse(data) as StreamEvent)
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
}
