import type { ToolCall } from '../../../desktop/protocol'

export type { ToolCall } from '../../../desktop/protocol'

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools?: ToolCall[]
  error?: string
  pending?: boolean
}
