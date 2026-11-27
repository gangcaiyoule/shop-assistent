export type ToolCall = { call_id: string; tool: string; input: unknown; result?: unknown; ok?: boolean }

export type Conversation = {
  id: string
  scenario_id: string
  turns: { question: string; answer: string; tools: ToolCall[]; error?: string; finished: boolean }[]
}

type ConversationRef = Pick<Conversation, 'id' | 'scenario_id'>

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
