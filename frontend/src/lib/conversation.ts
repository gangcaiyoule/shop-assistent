import type { AssistantPart, ToolCall } from '../../../desktop/protocol'
import type { ChartPayload, DataContext } from '../../../desktop/data-contract'

export type { ToolCall } from '../../../desktop/protocol'

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools?: ToolCall[]
  error?: string
  pending?: boolean
  context?: DataContext
  charts?: ChartPayload[]
  parts?: AssistantPart[]
}
