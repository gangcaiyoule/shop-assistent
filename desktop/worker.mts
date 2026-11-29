import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runAgent } from './agent.mjs'
import { createAttachmentStore } from './attachment-store.mjs'
import { attachmentCommandSchema, type AttachmentCommand, type AttachmentOutput } from './attachment-contract.js'
import { ConversationStore, requireWorkspace } from './conversation-store.mjs'
import { chatSendOptionsSchema, dataContextSchema, type ChatSendOptions, type ContextReference } from './context-contract.js'
import { createWorkbookStore, WorkbookError } from './data/workbook-store.mjs'
import { completeInterruptedTools, inputSignature, prepareReferences, taskToolFailure, waitForWrite } from './run-context.mjs'
import { createTaskService, taskCommandSchema } from './task-service.mjs'
import type { TaskCommand, TaskDefinition, TaskInput, TaskRun } from './task-contract.js'
import { applyEvent, type DataCommand, type DataOutput, type Reply, type Request, type Turn } from './protocol.js'

const parent = process.parentPort
if (!parent || !process.argv[2]) throw new Error('请从店知应用启动 Agent。')

const profile = process.argv[2]
const configDir = join(profile, 'agent-profile')
const workbooks = createWorkbookStore(profile)
const attachments = createAttachmentStore(profile, workbooks)
const conversations = new ConversationStore(profile)
let active: { id: string; controller: AbortController; done: Promise<void> } | undefined
let backgroundRuns = 0
let dataWrites = 0
let pendingDataWrite: Promise<void> = Promise.resolve()
let shuttingDown = false
const notifications = new Map<string, { resolve(): void; reject(error: Error): void }>()

function reply(value: Reply) { parent!.postMessage(value) }

async function findWorkspace(workspaceId: string) {
  const workspace = (await conversations.snapshot()).workspaces.find((item) => item.id === workspaceId)
  if (!workspace) throw new Error('找不到任务绑定的工作文件夹。')
  await requireWorkspace(workspace.path)
  return workspace
}

function workbookPaths(references: ContextReference[], records: { workbook?: { fileId: string } }[] = []) {
  const ids = new Set(references.flatMap((reference) => reference.kind === 'table' ? [reference.context.fileId] : reference.sources.map((source) => source.fileId)))
  for (const record of records) if (record.workbook) ids.add(record.workbook.fileId)
  return Object.fromEntries([...ids].map((fileId) => [fileId, join(profile, 'workbooks', fileId, 'workbook.xlsx')]))
}

async function notifyTask(task: TaskDefinition, run: TaskRun) {
  if (shuttingDown) throw new Error('应用正在关闭，结果已保存至执行记录。')
  const notificationId = randomUUID()
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      notifications.delete(notificationId)
      reject(new Error('未收到桌面通知确认。'))
    }, 10_000)
    notifications.set(notificationId, {
      resolve() { clearTimeout(timeout); notifications.delete(notificationId); resolve() },
      reject(error) { clearTimeout(timeout); notifications.delete(notificationId); reject(error) },
    })
    reply({ notificationId, notification: {
      title: `${task.title} · ${run.status === 'succeeded' ? '已完成' : '执行失败'}`,
      body: (run.error || run.output || '执行记录已更新。').replace(/[#*`]/g, '').slice(0, 180),
      taskId: task.id, runId: run.id,
    } })
  })
}

const tasks = createTaskService(profile, {
  canRun: () => !shuttingDown && !active && dataWrites === 0,
  async validateTask(input: TaskInput) {
    await findWorkspace(input.workspaceId)
    await prepareReferences(workbooks, input.references ?? [], undefined, true)
  },
  onChanged: (event) => reply({ taskEvent: event }),
  notify: notifyTask,
  async execute(task, run, signal) {
    backgroundRuns += 1
    const controller = new AbortController()
    const abort = () => controller.abort(signal.reason ?? new Error('任务已停止。'))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    const turn: Turn = { question: task.prompt, answer: '', tools: [], finished: false }
    try {
      // A save may have started after the scheduler's canRun check. Reserve the reader first,
      // then await that existing write before reading revisions or making SDK input copies.
      await waitForWrite(pendingDataWrite, controller.signal)
      controller.signal.throwIfAborted()
      const workspace = await findWorkspace(task.workspaceId)
      // Each background run owns its cwd and SDK profile. It cannot resume or overwrite a chat run.
      const directory = join(workspace.path, '.shop-assistant', 'tasks', task.id, run.id)
      const taskConfig = join(profile, 'task-agent-profiles', run.id)
      await Promise.all([mkdir(directory, { recursive: true }), mkdir(taskConfig, { recursive: true })])
      // A recurring task reads the latest saved data with its original range and filters.
      const references = await prepareReferences(workbooks, task.references ?? [], undefined, true)
      await runAgent({
        workspace: directory, configDir: taskConfig, controller, previous: [],
        message: `这是定时任务「${task.title}」。原始工作文件夹是 ${JSON.stringify(workspace.path)}，可从该目录读取业务文件。当前目录是本次任务的独立执行目录，生成结果放在当前目录的 outputs 中。\n\n${task.prompt}`,
        references, webEnabled: task.webEnabled !== false, workbooks, workbookPaths: workbookPaths(references),
        emit(event) { applyEvent(turn, event) },
      })
      turn.finished = true
      return { output: turn.answer, tools: turn.tools, charts: turn.charts, error: taskToolFailure(turn) }
    } catch (error) {
      completeInterruptedTools(turn)
      return {
        output: turn.answer, tools: turn.tools, charts: turn.charts,
        error: controller.signal.aborted ? String(controller.signal.reason?.message ?? '任务已停止。') : error instanceof Error ? error.message : '任务执行失败。',
      }
    } finally {
      signal.removeEventListener('abort', abort)
      backgroundRuns -= 1
    }
  },
})
const ready = tasks.start()
// Keep initialization failures available to IPC without creating an unhandled rejection.
void ready.catch(() => undefined)

async function executeData(command: DataCommand): Promise<DataOutput> {
  switch (command.method) {
    case 'saveSheet': {
      if (active || backgroundRuns) throw new WorkbookError('WRITE_FAILED', '助手或定时任务正在分析，请等待结束或先停止执行再保存修改。')
      if (dataWrites) throw new WorkbookError('WRITE_FAILED', '正在保存数据，请完成后再保存其他修改。')
      dataWrites += 1
      let finishWrite!: () => void
      pendingDataWrite = new Promise<void>((resolve) => { finishWrite = resolve })
      try { return await workbooks.saveSheet(command.input) }
      finally { dataWrites -= 1; finishWrite() }
    }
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
  try { reply({ id, value: { ok: true, data: await executeData(command) } }) }
  catch (error) {
    const known = error instanceof WorkbookError
    reply({ id, value: { ok: false, error: {
      code: known ? error.code : 'READ_FAILED', message: known ? error.message : '无法读取本机数据，请重试。',
    } } })
  }
}

async function executeAttachment(command: AttachmentCommand): Promise<AttachmentOutput> {
  if (command.method === 'addFile') return attachments.addFile(command.path)
  const input = attachmentCommandSchema.parse(command)
  switch (input.method) {
    case 'add': return attachments.add(input.input)
    case 'confirmWorkbook': return attachments.confirmWorkbook(input.id, input.sheets)
    case 'remove': await attachments.remove(input.id); return undefined
    case 'preview': return attachments.preview(input.id)
    default: throw new Error('无效的附件操作。')
  }
}

async function executeTask(command: TaskCommand) {
  const input = taskCommandSchema.parse(command)
  switch (input.method) {
    case 'list': return tasks.list()
    case 'save': return tasks.save(input.input)
    case 'remove': await tasks.remove(input.id); return undefined
    case 'setEnabled': return tasks.setEnabled(input.id, input.enabled)
    case 'runNow': return tasks.runNow(input.id)
    case 'cancel': await tasks.cancel(input.runId); return undefined
    case 'runs': return tasks.runs(input.taskId)
  }
}

async function send(request: Extract<Request, { action: 'send' }>) {
  if (shuttingDown) throw new Error('应用正在关闭。')
  if (active) throw new Error('当前对话正在回复。')
  if (dataWrites) throw new Error('正在保存数据，请完成后再提问。')
  const controller = new AbortController()
  let finish!: () => void
  const done = new Promise<void>((resolve) => { finish = resolve })
  active = { id: request.runId, controller, done }
  const timeout = setTimeout(() => controller.abort(new Error('本轮执行超过 10 分钟，已停止。')), 600_000)
  try {
    const rawOptions = chatSendOptionsSchema.parse(request.options ?? {})
    const context = dataContextSchema.optional().parse(request.context)
    const references = await prepareReferences(workbooks, rawOptions.references ?? [], context)
    const resolved = await attachments.resolve(rawOptions.attachmentIds ?? [])
    const options: ChatSendOptions = { ...rawOptions, references }
    const records = resolved.map((attachment) => attachment.record)
    const { conversation, workspace } = await conversations.begin(request.message)
    const previous = conversation.turns.slice(-12)
    const turn: Turn = { question: request.message, answer: '', tools: [], finished: false, context, options, attachments: records }
    const last = conversation.turns.at(-1)
    const sessionId = last && inputSignature(last.context, last.options, last.attachments) === inputSignature(context, options, records) ? conversation.sessionId : undefined
    conversation.sessionId = undefined
    conversation.turns = [...conversation.turns.slice(-49), turn]
    await conversations.save(conversation)
    const { turns: _turns, sessionId: _sessionId, ...summary } = conversation
    reply({ runId: request.runId, event: { type: 'conversation_started', conversation: summary } })
    try {
      await mkdir(configDir, { recursive: true })
      conversation.sessionId = await runAgent({
        sessionId, workspace: workspace.path, configDir, controller, previous, message: request.message,
        references, attachments: resolved, webEnabled: options.webEnabled !== false, workbooks,
        workbookPaths: workbookPaths(references, records),
        emit(event) { applyEvent(turn, event); reply({ runId: request.runId, event }) },
      })
      turn.finished = true
    } catch (error) {
      turn.error = controller.signal.aborted ? String(controller.signal.reason?.message ?? '已停止回复。') : error instanceof Error ? error.message : 'Agent 执行失败。'
      completeInterruptedTools(turn)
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
    if (data.action === 'notificationResult') {
      const notification = notifications.get(data.id)
      if (data.error) notification?.reject(new Error(data.error))
      else notification?.resolve()
      return
    }
    if (data.action === 'shutdown') {
      shuttingDown = true
      const running = active
      running?.controller.abort(new Error('应用已关闭。'))
      for (const notification of [...notifications.values()]) notification.reject(new Error('应用正在关闭。'))
      await Promise.all([running?.done, pendingDataWrite, ready.then(() => tasks.shutdown()).catch(() => undefined)])
      reply({ id: data.id })
      return
    }
    // A damaged task file should not prevent access to conversations or local workbooks.
    if (data.action === 'task') await ready
    if (shuttingDown) throw new Error('应用正在关闭。')
    switch (data.action) {
      case 'data': await handleData(data.id, data.command); return
      case 'attachment': reply({ id: data.id, value: await executeAttachment(data.command) }); return
      case 'task': reply({ id: data.id, value: await executeTask(data.command) }); return
      case 'history': reply({ id: data.id, value: await conversations.snapshot() }); return
      case 'send': await send(data); break
      case 'cancel': if (active?.id === data.runId) active.controller.abort(new Error('已停止回复。')); break
      case 'reset':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.newConversation() }); return
      case 'selectWorkspace':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.selectWorkspace(data.workspaceId) }); return
      case 'addWorkspace':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.addWorkspace(data.path) }); return
      case 'openConversation':
        if (active) throw new Error('请先停止当前回复。')
        reply({ id: data.id, value: await conversations.open(data.conversationId) }); return
    }
    reply({ id: data.id })
  } catch (error) { reply({ id: data.id, error: error instanceof Error ? error.message : '本地 Agent 请求失败。' }) }
})
