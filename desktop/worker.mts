import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runAgent } from './agent.mjs'
import { ConversationStore } from './conversation-store.mjs'
import { createWorkbookStore, WorkbookError } from './data/workbook-store.mjs'
import { applyEvent, type DataCommand, type DataOutput, type Reply, type Request, type Turn } from './protocol.js'

const parent = process.parentPort
if (!parent || !process.argv[2]) throw new Error('请从店知应用启动 Agent。')

const profile = process.argv[2]
const configDir = join(profile, 'agent-profile')
const workbooks = createWorkbookStore(profile)
const conversations = new ConversationStore(profile)
let active: { id: string; controller: AbortController; done: Promise<void> } | undefined

function reply(value: Reply) {
  parent!.postMessage(value)
}

function executeData(command: DataCommand): Promise<DataOutput> {
  switch (command.method) {
    case 'saveSheet':
      if (active) throw new WorkbookError('WRITE_FAILED', '助手正在分析，请先停止回复再保存修改。')
      return workbooks.saveSheet(command.input)
    case 'pickWorkbook': return workbooks.pickWorkbook(command.filePath)
    case 'listWorkbooks': return workbooks.listWorkbooks()
    case 'previewSheet': return workbooks.previewSheet(command.input)
    case 'commitImport': return workbooks.commitImport(command.input)
    case 'discardPreview': return workbooks.discardPreview(command.input)
    case 'readSheetPage': return workbooks.readSheetPage(command.input)
    case 'readRange': return workbooks.readRange(command.input)
  }
}

async function handleData(id: string, command: DataCommand) {
  try {
    reply({ id, value: { ok: true, data: await executeData(command) } })
  } catch (error) {
    const known = error instanceof WorkbookError
    reply({ id, value: { ok: false, error: {
      code: known ? error.code : 'READ_FAILED',
      message: known ? error.message : '无法读取本机数据，请重试。',
    } } })
  }
}

async function send(request: Extract<Request, { action: 'send' }>) {
  if (active) throw new Error('当前对话正在回复。')
  const controller = new AbortController()
  let finish!: () => void
  const done = new Promise<void>((resolve) => { finish = resolve })
  active = { id: request.runId, controller, done }
  const timeout = setTimeout(() => controller.abort(new Error('本轮执行超过 10 分钟，已停止。')), 600_000)
  try {
    const { conversation, workspace } = await conversations.begin(request.message)
    const fileId = request.context?.fileId
    const previous = conversation.turns.filter((turn) => turn.context?.fileId === fileId).slice(-12)
    const turn: Turn = { question: request.message, answer: '', tools: [], finished: false, context: request.context }
    const sessionId = conversation.turns.at(-1)?.context?.fileId === fileId ? conversation.sessionId : undefined
    conversation.sessionId = undefined
    conversation.turns = [...conversation.turns.slice(-49), turn]
    await conversations.save(conversation)
    const { turns: _turns, sessionId: _sessionId, ...summary } = conversation
    reply({ runId: request.runId, event: { type: 'conversation_started', conversation: summary } })
    try {
      await mkdir(configDir, { recursive: true })
      conversation.sessionId = await runAgent({
        sessionId, workspace: workspace.path, configDir, controller, previous,
        message: request.message,
        data: request.context ? { context: request.context, store: workbooks, workbookPath: join(profile, 'workbooks', request.context.fileId, 'workbook.xlsx') } : undefined,
        emit(event) {
          applyEvent(turn, event)
          reply({ runId: request.runId, event })
        },
      })
      turn.finished = true
    } catch (error) {
      turn.error = controller.signal.aborted
        ? String(controller.signal.reason?.message ?? '已停止回复。')
        : error instanceof Error ? error.message : 'Agent 执行失败。'
      for (const tool of turn.tools) {
        if (tool.result === undefined) {
          tool.ok = false
          tool.result = { error: '调用已中断。' }
        }
      }
    }
    await conversations.save(conversation)
    if (turn.error) throw new Error(turn.error)
  } finally {
    clearTimeout(timeout)
    active = undefined
    finish()
  }
}

parent.on('message', async ({ data }: { data: Request }) => {
  try {
    switch (data.action) {
      case 'shutdown': {
        const running = active
        running?.controller.abort(new Error('应用已关闭。'))
        await running?.done
        break
      }
      case 'data':
        await handleData(data.id, data.command)
        return
      case 'history':
        reply({ id: data.id, value: await conversations.snapshot() })
        return
      case 'send':
        await send(data)
        break
      case 'cancel':
        if (active?.id === data.runId) active.controller.abort(new Error('已停止回复。'))
        break
      case 'reset':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.newConversation() })
        return
      case 'selectWorkspace':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.selectWorkspace(data.workspaceId) })
        return
      case 'addWorkspace':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.addWorkspace(data.path) })
        return
      case 'openConversation':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.open(data.conversationId) })
        return
    }
    reply({ id: data.id })
  } catch (error) {
    reply({ id: data.id, error: error instanceof Error ? error.message : '本地 Agent 请求失败。' })
  }
})
