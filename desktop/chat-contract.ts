import type { Turn } from './protocol.js'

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

export type Conversation = ConversationSummary & { sessionId?: string; turns: Turn[] }

export type ChatSnapshot = {
  workspaces: Workspace[]
  conversations: ConversationSummary[]
  draftWorkspaceId: string
  current?: Conversation
}
