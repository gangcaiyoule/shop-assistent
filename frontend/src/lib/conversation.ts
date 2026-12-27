import type { AssistantPart, ToolCall, SteeringMessage, ChatTask } from '../../../desktop/protocol'
import type { ChannelRecovery } from '../../../desktop/channel-recovery.mjs'
import type { UserQuestionCard } from '../../../desktop/user-question-contract.mjs'
import type { ChartPayload, DataContext } from '../../../desktop/data-contract'
import type { AttachmentRecord } from '../../../desktop/attachment-contract'
import type { ChatSendOptions } from '../../../desktop/context-contract'
import type { OutputArtifact } from '../../../desktop/artifact-contract'

export type { ToolCall } from '../../../desktop/protocol'

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools?: ToolCall[]
  error?: string
  pending?: boolean
  task?: ChatTask
  context?: DataContext
  charts?: ChartPayload[]
  parts?: AssistantPart[]
  options?: ChatSendOptions
  attachments?: AttachmentRecord[]
  artifacts?: OutputArtifact[]
  steering?: SteeringMessage[]
  channelRecoveries?: ChannelRecovery[]
  userQuestions?: UserQuestionCard[]
}
