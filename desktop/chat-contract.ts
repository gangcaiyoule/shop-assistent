import type { Turn } from './protocol.js'
import type { ContextReference } from './context-contract.js'

export const CONVERSATION_TITLE_MAX = 60

export function normalizeConversationTitle(input: string) {
  if (input.includes('\0')) throw new Error('对话名称包含无效字符。')
  const title = input.replace(/\s+/g, ' ').trim()
  if (!title) throw new Error('对话名称不能为空。')
  if (Array.from(title).length > CONVERSATION_TITLE_MAX) throw new Error(`对话名称不能超过 ${CONVERSATION_TITLE_MAX} 个字符。`)
  return title
}

export type ConversationTitleSource = 'auto' | 'user'

export type Workspace = {
  id: string
  name: string
  path: string
  isDefault: boolean
  available: boolean
}

export type ConversationSummary = {
  id: string
  workspaceId: string
  title: string
  createdAt: string
  updatedAt: string
  turnCount: number
  titleSource?: ConversationTitleSource
  hasPausedTask?: boolean
}

export type ConversationResources = { workbookIds: string[]; attachmentIds: string[]; references: ContextReference[] }
export type Conversation = ConversationSummary & { sessionId?: string; sessionPolicy?: string; resources?: ConversationResources; turns: Turn[] }

export type ActiveChatRun = { runId: string; revision: number; conversation: ConversationSummary; turn: Turn }

export type ChatSnapshot = {
  workspaces: Workspace[]
  conversations: ConversationSummary[]
  draftWorkspaceId: string
  current?: Conversation
  activeRuns?: ActiveChatRun[]
}
