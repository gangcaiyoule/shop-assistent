import type { ContextReference } from './context-contract.js'
import type { ChartPayload } from './data-contract.js'
import type { AssistantPart, ResearchTaskProgress, ToolCall } from './protocol.js'
import type { OutputArtifact } from './artifact-contract.js'

export type TaskSchedule =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'interval'; minutes: number }

export type TaskKind = 'agent' | 'builtin'
export type BuiltinTaskId = 'inventory-shortage'

/** Structured outcome of the built-in inventory check, kept beside the readable report. */
export type InventoryCheckResult = {
  state: 'clear' | 'shortage' | 'unavailable'
  checkedDate?: string
  count: number
  thresholdDays: number
  reason?: 'missing_workbook' | 'missing_date'
}

export type TaskInput = {
  title: string
  prompt: string
  kind?: TaskKind
  builtinId?: BuiltinTaskId
  workspaceId: string
  schedule: TaskSchedule
  timezone: string
  enabled: boolean
  notifyOnFinish: boolean
  webEnabled?: boolean
  references?: ContextReference[]
}

export type TaskRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
export type TaskDefinition = TaskInput & {
  id: string
  revision: number
  createdAt: string
  updatedAt: string
  nextRunAt?: string
  lastRunAt?: string
  lastStatus?: TaskRunStatus
}

export type TaskChildRun = ResearchTaskProgress & {
  parentRunId: string
  kind: 'research_worker' | 'agent_worker' | 'synthesis_worker'
  objective: string
  output?: string
  error?: string
  returnedCount?: number
  warnings?: string[]
}
export type TaskRun = {
  id: string
  taskId: string
  taskTitle: string
  taskRevision: number
  trigger: 'schedule' | 'manual'
  status: TaskRunStatus
  scheduledAt: string
  startedAt?: string
  finishedAt?: string
  snapshot: TaskInput
  output: string
  parts?: AssistantPart[]
  lastActivityAt?: string
  tools: ToolCall[]
  charts?: ChartPayload[]
  artifacts?: OutputArtifact[]
  error?: string
  notificationSent?: boolean
  notificationError?: string
  checkResult?: InventoryCheckResult
  children?: TaskChildRun[]
}

export type TaskExecutionResult = {
  parts?: AssistantPart[]
  output: string
  tools?: ToolCall[]
  charts?: ChartPayload[]
  artifacts?: OutputArtifact[]
  children?: TaskChildRun[]
  error?: string
  notify?: boolean
  checkResult?: InventoryCheckResult
}

export type TaskEvent = { type: 'changed' } | { type: 'run'; run: TaskRun }

/** Sent to the main process when a scheduled run finishes and needs to reach the user. */
export type TaskNotification = {
  title: string
  body: string
  taskId: string
  runId: string
  status: TaskRunStatus
  output?: string
  error?: string
  artifacts?: { id: string; name: string; kind: string }[]
  alert?: boolean
}

export type DesktopTasks = {
  list(): Promise<TaskDefinition[]>
  save(input: TaskInput & { id?: string }): Promise<TaskDefinition>
  remove(id: string): Promise<void>
  setEnabled(id: string, enabled: boolean): Promise<TaskDefinition>
  runNow(id: string): Promise<TaskRun>
  cancel(runId: string): Promise<void>
  runs(taskId?: string): Promise<TaskRun[]>
  onEvent(listener: (event: TaskEvent) => void): () => void
}

export type TaskCommand =
  | { method: 'list' }
  | { method: 'save'; input: TaskInput & { id?: string } }
  | { method: 'remove'; id: string }
  | { method: 'setEnabled'; id: string; enabled: boolean }
  | { method: 'runNow'; id: string }
  | { method: 'cancel'; runId: string }
  | { method: 'runs'; taskId?: string }

export type TaskCommandResult = TaskDefinition[] | TaskDefinition | TaskRun[] | TaskRun | undefined
