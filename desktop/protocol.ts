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
}

export type ChatEvent = { type: 'assistant_delta'; text: string }
  | ({ type: 'tool_start' | 'tool_result' } & ToolCall)

export type DesktopChat = {
  history(): Promise<Turn[]>
  reset(): Promise<void>
  send(runId: string, message: string): Promise<void>
  cancel(runId: string): Promise<void>
  onEvent(listener: (runId: string, event: ChatEvent) => void): () => void
}

export type Request = { id: string } & (
  { action: 'history' | 'reset' }
  | { action: 'send'; runId: string; message: string }
  | { action: 'cancel'; runId: string }
)

export type Reply = { id: string; value?: Turn[]; error?: string }
  | { runId: string; event: ChatEvent }

export function applyEvent(turn: Turn, event: ChatEvent) {
  if (event.type === 'assistant_delta') {
    turn.answer += event.text
    return
  }
  const { type: _type, ...call } = event
  const index = turn.tools.findIndex((item) => item.call_id === call.call_id)
  if (index === -1) turn.tools.push(call)
  else turn.tools[index] = call
}
