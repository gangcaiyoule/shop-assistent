import type {
  SaveSheetInput, ChartPayload, CommitImportInput, DataContext, DataReply, DesktopData, ImportPreview,
  PreviewRef, PreviewSheetInput, RangeRef, SheetPage, SheetPageInput, WorkbookSummary,
} from './data-contract.js'
import type { ChatSnapshot, ConversationSummary } from './chat-contract.js'
import type { ChatSendOptions, ContextReference } from './context-contract.js'
import type { AttachmentCommand, AttachmentOutput, AttachmentRecord, DesktopAttachments } from './attachment-contract.js'
import type { DesktopTasks, TaskCommand, TaskCommandResult, TaskEvent, TaskNotification } from './task-contract.js'
import type { DesktopFeishu } from './feishu/contract.js'
import type { ArtifactCommand, ArtifactOutput, DesktopArtifacts, OutputArtifact } from './artifact-contract.js'
import type { DesktopResearch, ResearchCommand, ResearchStatus } from './research-contract.js'
import type { ChannelRecovery, ChannelResponse } from './channel-recovery.mjs'
import type { ResearchCheckpoint } from './research-jobs.mjs'
import type { DesktopXianyuStore, GudongCommand, GudongStatus } from './gudong-contract.js'
import type { DashboardData } from './dashboard-contract.js'
import type { UserQuestionAnswerCommand, UserQuestionCard } from './user-question-contract.mjs'

export type ToolCall = {
  call_id: string
  tool: string
  input: unknown
  result?: unknown
  ok?: boolean
  elapsedSeconds?: number
  researchTaskId?: string
  agentRole?: string
}

export type SteeringMessage = { id: string; text: string; status: 'queued' | 'received' | 'failed'; error?: string; references?: ContextReference[] }

export type ResearchTaskProgress = { taskId: string; role: string; source: string; objective?: string; status: 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'timeout'; startedAt?: string; finishedAt?: string }
export type AssistantPart = { type: 'text'; text: string; final?: boolean } | { type: 'tool'; call_id: string } | { type: 'steering'; id: string }

export type ChatTaskState = 'running' | 'pausing' | 'paused' | 'cancelling' | 'cancelled' | 'succeeded' | 'failed'
export type ChatTask = { id: string; state: ChatTaskState; canPause?: boolean }
export type FeishuOrigin = { chatId: string; threadId: string; messageId: string; openId: string; group: boolean }
export type ChatTaskTarget = ChatTask & { runId: string; conversationId: string; origin?: FeishuOrigin }

export type Turn = {
  task?: ChatTask
  feishuOrigin?: FeishuOrigin
  researchCheckpoint?: ResearchCheckpoint
  runId?: string
  question: string
  answer: string
  tools: ToolCall[]
  finished: boolean
  error?: string
  context?: DataContext
  charts?: ChartPayload[]
  parts?: AssistantPart[]
  options?: ChatSendOptions
  attachments?: AttachmentRecord[]
  artifacts?: OutputArtifact[]
  steering?: SteeringMessage[]
  channelRecoveries?: ChannelRecovery[]
  userQuestions?: UserQuestionCard[]
  researchTasks?: ResearchTaskProgress[]
}

export type ChatEvent = { type: 'assistant_delta'; text: string }
  | { type: 'assistant_final'; text: string }
  | ({ type: 'tool_start' | 'tool_result' } & ToolCall)
  | { type: 'chart_ready'; chart: ChartPayload }
  | { type: 'tool_progress'; call_id: string; elapsedSeconds: number }
  | ({ type: 'research_task_start' | 'research_task_result'; taskId: string; role: string; source: string; status: 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'timeout'; objective?: string; startedAt?: string; finishedAt?: string })
  | { type: 'conversation_started'; conversation: ConversationSummary; turn?: Turn }
  | { type: 'conversation_finished'; conversation: ConversationSummary; turn: Turn }
  | { type: 'message_accepted'; attachments: AttachmentRecord[]; options?: ChatSendOptions; text?: string }
  | { type: 'artifact_ready'; artifact: OutputArtifact }
  | { type: 'steering'; message: SteeringMessage }
  | { type: 'task_state'; task: ChatTask }
  | { type: 'channel_recovery'; card: ChannelRecovery }
  | { type: 'user_question'; card: UserQuestionCard }

export type DesktopChat = {
  history(): Promise<ChatSnapshot>
  reset(): Promise<ChatSnapshot>
  pickWorkspace(): Promise<ChatSnapshot | null>
  selectWorkspace(workspaceId: string): Promise<ChatSnapshot>
  openConversation(conversationId: string): Promise<ChatSnapshot>
  renameConversation(conversationId: string, title: string): Promise<ChatSnapshot>
  deleteConversation(conversationId: string): Promise<ChatSnapshot>
  reorderConversations(workspaceId: string, conversationIds: string[]): Promise<ChatSnapshot>
  send(runId: string, message: string, context?: DataContext, options?: ChatSendOptions): Promise<void>
  cancel(runId: string): Promise<void>
  pause?(runId: string): Promise<void>
  resume?(conversationId: string, taskId: string): Promise<void>
  cancelPaused?(conversationId: string, taskId: string): Promise<void>
  steer(runId: string, messageId: string, message: string, references?: ContextReference[]): Promise<void>
  respondChannel(input: ChannelResponse): Promise<void>
  answerQuestion(input: UserQuestionAnswerCommand): Promise<void>
  onEvent(listener: (runId: string, event: ChatEvent, revision?: number) => void): () => void
}

export type FrameState = { maximized: boolean }

export type DesktopFrame = {
  minimize(): Promise<FrameState>
  toggleMaximize(): Promise<FrameState>
  close(): Promise<FrameState>
  state(): Promise<FrameState>
  onState(listener: (state: FrameState) => void): () => void
}

export type DesktopAPI = DesktopChat & { frame?: DesktopFrame; data: DesktopData; attachments?: DesktopAttachments; tasks?: DesktopTasks; artifacts?: DesktopArtifacts; research?: DesktopResearch; xianyuStore?: DesktopXianyuStore; feishu?: DesktopFeishu }

export type DataCommand =
  | { method: 'saveSheet'; input: SaveSheetInput }
  | { method: 'pickWorkbook'; filePath: string }
  | { method: 'listWorkbooks' }
  | { method: 'previewSheet'; input: PreviewSheetInput }
  | { method: 'commitImport'; input: CommitImportInput }
  | { method: 'discardPreview'; input: PreviewRef }
  | { method: 'readSheetPage'; input: SheetPageInput }
  | { method: 'readRange'; input: RangeRef }
  | { method: 'dashboard' }

export type DataOutput = ImportPreview | WorkbookSummary | WorkbookSummary[] | SheetPage | DashboardData | null
export type WorkerValue = ChatTaskTarget | ChatSnapshot | DataReply<DataOutput> | AttachmentOutput | TaskCommandResult | ArtifactOutput | ResearchStatus | GudongStatus

export type Request = { id: string } & (
  { action: 'history' | 'reset' | 'shutdown' }
  | { action: 'addWorkspace'; path: string }
  | { action: 'selectWorkspace'; workspaceId: string }
  | { action: 'openConversation'; conversationId: string }
  | { action: 'renameConversation'; conversationId: string; title: string }
  | { action: 'deleteConversation'; conversationId: string }
  | { action: 'reorderConversations'; workspaceId: string; conversationIds: string[] }
  | { action: 'send'; runId: string; message: string; context?: DataContext; options?: ChatSendOptions; conversationId?: string; feishuContext?: string; feishuOrigin?: FeishuOrigin; workspaceId?: string; resumeTaskId?: string }
  | { action: 'cancel' | 'pause'; runId: string }
  | { action: 'cancelPaused'; conversationId: string; taskId: string }
  | { action: 'taskTarget'; conversationId: string }
  | { action: 'steer'; runId: string; messageId: string; message: string; references?: ContextReference[] }
  | { action: 'channelResponse'; input: ChannelResponse }
  | { action: 'answerQuestion'; input: UserQuestionAnswerCommand }
  | { action: 'data'; command: DataCommand }
  | { action: 'attachment'; command: AttachmentCommand }
  | { action: 'task'; command: TaskCommand }
  | { action: 'artifact'; command: ArtifactCommand }
  | { action: 'research'; command: ResearchCommand }
  | { action: 'xianyuStore'; command: GudongCommand }
  | { action: 'notificationResult'; error?: string }
)

export type Reply = { id: string; value?: WorkerValue; error?: string }
  | { runId: string; event: ChatEvent; revision?: number }
  | { taskEvent: TaskEvent }
  | { notificationId: string; notification: TaskNotification }

export function applyEvent(turn: Turn, event: ChatEvent) {
  if (event.type === 'conversation_started' || event.type === 'message_accepted') return
  if (event.type === 'task_state') { turn.task = event.task; return }
  if (event.type === 'assistant_final') {
    const last = turn.parts?.at(-1)
    if (last?.type === 'text') last.final = true
    return
  }
  if (event.type === 'channel_recovery') {
    const cards = turn.channelRecoveries ??= []
    const index = cards.findIndex((card) => card.id === event.card.id)
    if (index < 0) cards.push(structuredClone(event.card))
    else cards[index] = structuredClone(event.card)
    return
  }
  if (event.type === 'user_question') {
    const cards = turn.userQuestions ??= []
    const index = cards.findIndex((card) => card.id === event.card.id)
    if (index < 0) cards.push(structuredClone(event.card))
    else cards[index] = structuredClone(event.card)
    return
  }
  if (event.type === 'steering') {
    const messages = turn.steering ??= []
    const index = messages.findIndex((message) => message.id === event.message.id)
    if (index < 0) messages.push({ ...event.message })
    else messages[index] = { ...event.message }
    if (event.message.status === 'received' && !turn.parts?.some((part) => part.type === 'steering' && part.id === event.message.id)) {
      (turn.parts ??= []).push({ type: 'steering', id: event.message.id })
    }
    return
  }
  if (event.type === 'artifact_ready') {
    const artifacts = turn.artifacts ??= []
    if (!artifacts.some((artifact) => artifact.id === event.artifact.id)) artifacts.push(event.artifact)
    return
  }
  if (event.type === 'assistant_delta') {
    turn.answer += event.text
    const parts = turn.parts ??= []
    const last = parts.at(-1)
    if (last?.type === 'text') last.text += event.text
    else parts.push({ type: 'text', text: event.text })
    return
  }
  if (event.type === 'chart_ready') {
    const charts = turn.charts ??= []
    if (!charts.some((chart) => chart.chartId === event.chart.chartId)) charts.push(event.chart)
    return
  }
  if (event.type === 'tool_progress') {
    const call = turn.tools.find((item) => item.call_id === event.call_id)
    if (call && call.result === undefined) call.elapsedSeconds = event.elapsedSeconds
    return
  }
  if (event.type === 'research_task_start' || event.type === 'research_task_result') {
    const tasks = turn.researchTasks ??= []
    const index = tasks.findIndex((task) => task.taskId === event.taskId)
    const next = { taskId: event.taskId, role: event.role, source: event.source, objective: event.objective,
      status: event.status, startedAt: event.startedAt ?? (index >= 0 ? tasks[index].startedAt : undefined), finishedAt: event.finishedAt }
    if (index < 0) tasks.push(next)
    else tasks[index] = { ...tasks[index], ...next }
    return
  }
  if (event.type !== 'tool_start' && event.type !== 'tool_result') return
  const { type: _type, ...call } = event
  const index = turn.tools.findIndex((item) => item.call_id === call.call_id)
  if (index === -1) {
    turn.tools.push(call)
    const parts = turn.parts ??= []
    parts.push({ type: 'tool', call_id: call.call_id })
  } else turn.tools[index] = { ...turn.tools[index], ...call }
}
