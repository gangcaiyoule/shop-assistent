import type { Turn } from './protocol.js'
import type { ContextReference } from './context-contract.js'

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
