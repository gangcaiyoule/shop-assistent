import type {
  SaveSheetInput, ChartPayload, CommitImportInput, DataContext, DataReply, DesktopData, ImportPreview,
  PreviewRef, PreviewSheetInput, RangeRef, SheetPage, SheetPageInput, WorkbookSummary,
} from './data-contract.js'

export type ToolCall = {
  call_id: string
  tool: string
  input: unknown
  result?: unknown
  ok?: boolean
}

export type Turn = {
  question: string
  answer: string
  tools: ToolCall[]
  finished: boolean
  error?: string
  context?: DataContext
  charts?: ChartPayload[]
}

export type ChatEvent = { type: 'assistant_delta'; text: string }
  | ({ type: 'tool_start' | 'tool_result' } & ToolCall)
  | { type: 'chart_ready'; chart: ChartPayload }

export type DesktopChat = {
  history(): Promise<Turn[]>
  reset(): Promise<void>
  send(runId: string, message: string, context?: DataContext): Promise<void>
  cancel(runId: string): Promise<void>
  onEvent(listener: (runId: string, event: ChatEvent) => void): () => void
}

export type DesktopAPI = DesktopChat & { data: DesktopData }

export type DataCommand =
  | { method: 'saveSheet'; input: SaveSheetInput }
  | { method: 'pickWorkbook'; filePath: string }
  | { method: 'listWorkbooks' }
  | { method: 'previewSheet'; input: PreviewSheetInput }
  | { method: 'commitImport'; input: CommitImportInput }
  | { method: 'discardPreview'; input: PreviewRef }
  | { method: 'readSheetPage'; input: SheetPageInput }
  | { method: 'readRange'; input: RangeRef }

export type DataOutput = ImportPreview | WorkbookSummary | WorkbookSummary[] | SheetPage | null
export type WorkerValue = Turn[] | DataReply<DataOutput> | undefined

export type Request = { id: string } & (
  { action: 'history' | 'reset' }
  | { action: 'send'; runId: string; message: string; context?: DataContext }
  | { action: 'cancel'; runId: string }
  | { action: 'data'; command: DataCommand }
)

export type Reply = { id: string; value?: WorkerValue; error?: string }
  | { runId: string; event: ChatEvent }

export function applyEvent(turn: Turn, event: ChatEvent) {
  if (event.type === 'assistant_delta') {
    turn.answer += event.text
    return
  }
  if (event.type === 'chart_ready') {
    (turn.charts ??= []).push(event.chart)
    return
  }
  const { type: _type, ...call } = event
  const index = turn.tools.findIndex((item) => item.call_id === call.call_id)
  if (index === -1) turn.tools.push(call)
  else turn.tools[index] = call
}
