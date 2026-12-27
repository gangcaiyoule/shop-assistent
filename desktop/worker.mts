import { randomUUID } from 'node:crypto'
import { access, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runAgent } from './agent.mjs'
import { taskResearchOnly, taskExecutionMessage } from './agent-policy.mjs'
import { ResearchJobs } from './research-jobs.mjs'
import { SteeringInput } from './steering.mjs'
import { channelResponseSchema, channelResponseText, type ChannelResponse } from './channel-recovery.mjs'
import type { Conversation } from './chat-contract.js'
import { createAttachmentStore } from './attachment-store.mjs'
import { createAvailableWorkbookStore } from './attachment-workbook.mjs'
import { createArtifactStore } from './artifact-store.mjs'
import { createArtifactTools } from './artifact-tools.mjs'
import { artifactCommandSchema, type ArtifactCommand, type ArtifactOutput } from './artifact-contract.js'
import { conversationPolicy, conversationResources, replayImageIds } from './conversation-resources.mjs'
import { attachmentCommandSchema, type AttachmentCommand, type AttachmentOutput } from './attachment-contract.js'
import { ConversationStore, requireWorkspace } from './conversation-store.mjs'
import { recoverLegacyArtifacts } from './legacy-artifact-recovery.mjs'
import { chatSendOptionsSchema, dataContextSchema, type ChatSendOptions, type ContextReference } from './context-contract.js'
import { createWorkbookStore, WorkbookError } from './data/workbook-store.mjs'
import { buildDashboard } from './dashboard-data.mjs'
import { checkInventoryShortage } from './inventory-alert.mjs'
import { completeInterruptedTools, prepareReferences, taskToolFailure, waitForWrite } from './run-context.mjs'
import { UserQuestions } from './user-questions.mjs'
import { userQuestionAnswerCommandSchema, type UserQuestionAnswerCommand } from './user-question-contract.mjs'
import { createTaskService, taskCommandSchema } from './task-service.mjs'
import { createResearchService } from './research-service.mjs'
import { createResearchPlaywright } from './research-playwright.mjs'
import { createGudongRuntime } from './gudong-runtime.mjs'
import { researchCommandSchema } from './research-contract.js'
import type { TaskCommand, TaskDefinition, TaskInput, TaskNotification, TaskRun } from './task-contract.js'
import { applyEvent, type ChatTaskTarget, type DataCommand, type DataOutput, type Reply, type Request, type Turn } from './protocol.js'

const parent = process.parentPort
if (!parent || !process.argv[2]) throw new Error('请从店知应用启动 Agent。')

const profile = process.argv[2]
const configDir = join(profile, 'agent-profile')
const workbooks = createWorkbookStore(profile)
const attachments = createAttachmentStore(profile, workbooks)
const artifacts = createArtifactStore(profile)
const xianyuBrowser = createResearchPlaywright(profile, { source: 'xianyu' })
const research = createResearchService(profile, { xianyuBrowser })
const xianyuStore = createGudongRuntime(profile)
const conversations = new ConversationStore(profile)
type ActiveRun = { id: string; targetId?: string; cancelling?: boolean; pausing?: boolean; revision: number; controller: AbortController; done: Promise<void>; steering: SteeringInput; ready: boolean; conversation?: Conversation; emit?: (event: Parameters<typeof applyEvent>[1]) => void; questions?: UserQuestions }
const active = new Map<string, ActiveRun>()
// Serialize changes to the selected conversation only through request acceptance,
// never through the long-running agent execution.
let selectionQueue: Promise<unknown> = Promise.resolve()
function selectOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = selectionQueue.then(operation)
  selectionQueue = result.catch(() => undefined)
  return result
}
function conversationSummary(conversation: Conversation) {
  const { turns, sessionId: _sessionId, sessionPolicy: _policy, resources: _resources, ...summary } = conversation
  return { ...summary, titleSource: summary.titleSource ?? 'auto', hasPausedTask: turns.at(-1)?.task?.state === 'paused' }
}

async function snapshot() {
  const next = await conversations.snapshot()
  const activeRuns = []
  for (const run of active.values()) {
    const conversation = run.conversation
    const turn = conversation?.turns.at(-1)
    if (!conversation || turn?.runId !== run.id) continue
    if (conversation.id === next.current?.id) next.current = conversation
    activeRuns.push({ runId: run.id, revision: run.revision, conversation: conversationSummary(conversation), turn })
  }
  return structuredClone({ ...next, activeRuns })
}
let backgroundRuns = 0
let dataWrites = 0
let pendingDataWrite: Promise<void> = Promise.resolve()
let shuttingDown = false
let respondingChannel: symbol | undefined
const notifications = new Map<string, { resolve(): void; reject(error: Error): void }>()

function reply(value: Reply) { parent!.postMessage(value) }

async function findWorkspace(workspaceId: string) {
  const workspace = (await conversations.snapshot()).workspaces.find((item) => item.id === workspaceId)
  if (!workspace) throw new Error('找不到任务绑定的工作文件夹。')
  await requireWorkspace(workspace.path)
  return workspace
}

function workbookPaths(references: ContextReference[], records: { workbook?: { fileId: string } }[] = [], additionalIds: string[] = []) {
  const ids = new Set(references.flatMap((reference) => reference.kind === 'table' ? [reference.context.fileId] : reference.sources.map((source) => source.fileId)))
  for (const record of records) if (record.workbook) ids.add(record.workbook.fileId)
  for (const id of additionalIds) ids.add(id)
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
      title: task.kind === 'builtin' && task.builtinId === 'inventory-shortage'
        ? run.checkResult?.state === 'shortage'
          ? `原料库存告警：${run.checkResult.count} 项预计可用不足 ${run.checkResult.thresholdDays} 天`
          : '原料库存告警'
        : `${task.title} · ${run.status === 'succeeded' ? '已完成' : '执行失败'}`,
      body: (run.error || run.output || '执行记录已更新。').replace(/[#*`]/g, '').slice(0, 180),
      taskId: task.id,
      runId: run.id,
      status: run.status,
      output: run.output,
      error: run.error,
      artifacts: run.artifacts?.map(({ id, name, kind }) => ({ id, name, kind })),
      alert: task.kind === 'builtin' && task.builtinId === 'inventory-shortage',
    } satisfies TaskNotification })
  })
}

const tasks = createTaskService(profile, {
  canRun: () => !shuttingDown && !active.size && !respondingChannel && dataWrites === 0,
  async validateTask(input: TaskInput) {
    await findWorkspace(input.workspaceId)
    if (input.kind === 'builtin') return
    await prepareReferences(workbooks, input.references ?? [], undefined, true)
  },
  onChanged: (event) => reply({ taskEvent: event }),
  notify: notifyTask,
  async execute(task, run, signal, progress) {
    backgroundRuns += 1
    if (task.kind === 'builtin' && task.builtinId === 'inventory-shortage') {
      try {
        const result = await checkInventoryShortage(workbooks)
        return { output: result.output, notify: result.shouldNotify, checkResult: result.checkResult }
      } catch (error) {
        return { output: '', error: error instanceof Error ? error.message : '库存告警检查失败。', notify: true }
      } finally {
        backgroundRuns -= 1
      }
    }
    const controller = new AbortController()
    const abort = () => controller.abort(signal.reason ?? new Error('任务已停止。'))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    const turn: Turn = { question: task.prompt, answer: '', tools: [], finished: false }
    const emit = (event: Parameters<typeof applyEvent>[1]) => { applyEvent(turn, event); progress(event) }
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
      const publishing = createArtifactTools({ store: artifacts, scope: { workspaceId: task.workspaceId, runId: run.id, taskId: task.id }, cwd: directory, allowedRoots: [directory], signal: controller.signal,
        emit })
      await runAgent({
        workspace: directory, configDir: taskConfig, controller, previous: [],
        message: taskExecutionMessage(task, workspace.path), researchOnly: taskResearchOnly(task),
        references, webEnabled: task.webEnabled !== false, workbooks, workbookPaths: workbookPaths(references),
        workbookIds: [...new Set(references.flatMap((reference) => reference.kind === 'table' ? [reference.context.fileId] : reference.sources.map((source) => source.fileId)))],
        extraTools: publishing.tools, research, dataRegistry: publishing.registry,
        emit,
      })
      turn.finished = true
      return { output: turn.answer, tools: turn.tools, parts: turn.parts, charts: turn.charts, artifacts: turn.artifacts, error: taskToolFailure(turn) }
    } catch (error) {
      completeInterruptedTools(turn)
      return {
        output: turn.answer, tools: turn.tools, parts: turn.parts, charts: turn.charts, artifacts: turn.artifacts,
        error: controller.signal.aborted ? String(controller.signal.reason?.message ?? '任务已停止。') : error instanceof Error ? error.message : '任务执行失败。',
      }
    } finally {
      signal.removeEventListener('abort', abort)
      backgroundRuns -= 1
    }
  },
})
async function ensureBuiltinTasks() {
  const existing = (await tasks.list()).find((task) => task.kind === 'builtin' && task.builtinId === 'inventory-shortage')
  if (existing) return
  const workspace = (await conversations.snapshot()).workspaces.find((item) => item.available)
  if (!workspace) return
  await tasks.save({
    title: '原料缺货告警',
    prompt: '内置库存检查任务，不调用助手。',
    kind: 'builtin',
    builtinId: 'inventory-shortage',
    workspaceId: workspace.id,
    schedule: { kind: 'interval', minutes: 60 },
    timezone: 'Asia/Shanghai',
    enabled: true,
    notifyOnFinish: true,
    webEnabled: false,
  })
}

const ready = tasks.start()
void ready.then(() => ensureBuiltinTasks()).catch((error) => console.error('内置库存告警初始化失败：', error instanceof Error ? error.message : error))
// Keep initialization failures available to IPC without creating an unhandled rejection.
void ready.catch(() => undefined)

async function executeData(command: DataCommand): Promise<DataOutput> {
  switch (command.method) {
    case 'saveSheet': {
      if (active.size || backgroundRuns) throw new WorkbookError('WRITE_FAILED', '助手或定时任务正在分析，请等待结束或先停止执行再保存修改。')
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
    case 'dashboard': return buildDashboard(workbooks)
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
  if (command.method === 'get') return attachments.get(command.id)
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

async function executeArtifact(command: ArtifactCommand): Promise<ArtifactOutput> {
  if (command.method === 'resolvePath') return artifacts.resolvePath(command.id)
  if (command.method === 'copyTo') { await artifacts.copyTo(command.id, command.path); return undefined }
  const input = artifactCommandSchema.parse(command)
  switch (input.method) {
    case 'list': return artifacts.list(input.filter)
    case 'preview': return artifacts.preview(input.id)
    case 'chart': return artifacts.chart(input.id)
    default: throw new Error('这个产物操作必须通过桌面主进程。')
  }
}

async function recoverCurrentArtifacts() {
  try { await conversations.recoverArtifacts((conversation, workspace) => recoverLegacyArtifacts(conversation, workspace, artifacts)) }
  catch (error) { console.warn('历史生成文件暂未恢复，保留原有对话继续读取。', error instanceof Error ? error.message : String(error)) }
}

function taskForRun(run: ActiveRun) {
  const turn = run.conversation?.turns.at(-1)
  return turn?.runId === run.id ? turn : undefined
}

async function taskTarget(conversationId: string): Promise<ChatTaskTarget | undefined> {
  const run = [...active.values()].find(item => item.targetId === conversationId || item.conversation?.id === conversationId)
  const turn = run ? taskForRun(run) : (await conversations.get(conversationId).catch(error => {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
  }))?.conversation.turns.at(-1)
  if (run && !turn) return { id: run.id, runId: run.id, conversationId, state: run.cancelling ? 'cancelling' : 'running' }
  if (turn?.task && turn.runId) return { ...turn.task, runId: turn.runId, conversationId, origin: turn.feishuOrigin }
}

async function cancelPaused(conversationId: string, taskId: string) {
  await selectOperation(async () => {
    if ([...active.values()].some(run => run.conversation?.id === conversationId || run.targetId === conversationId)) throw new Error('该任务正在执行，请使用运行中的停止操作。')
    const { conversation } = await conversations.get(conversationId)
    const turn = conversation.turns.at(-1)
    if (!turn?.runId || turn.task?.id !== taskId || turn.task.state !== 'paused') throw new Error('任务已经离开暂停状态。')
    turn.task = { id: taskId, state: 'cancelled' }
    delete turn.researchCheckpoint
    turn.error = '已停止回复。'
    await conversations.save(conversation)
    reply({ runId: turn.runId, event: { type: 'conversation_finished', conversation: conversationSummary(conversation), turn } })
  })
}

async function send(request: Extract<Request, { action: 'send' }>) {
  if (shuttingDown) throw new Error('应用正在关闭。')
  if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
  if (active.has(request.runId)) throw new Error('这条请求正在执行。')
  if (dataWrites) throw new Error('正在保存数据，请完成后再提问。')
  const controller = new AbortController()
  let finish!: () => void
  const done = new Promise<void>((resolve) => { finish = resolve })
  let emitSteering: ((event: Parameters<typeof applyEvent>[1]) => void) | undefined
  const steering = new SteeringInput(message => {
    if (emitSteering) emitSteering({ type: 'steering', message })
    else if (message.status === 'failed') publish({ type: 'steering', message })
  })
  const run: ActiveRun = { id: request.runId, targetId: request.conversationId, revision: 0, controller, done, steering, ready: false }
  active.set(request.runId, run)
  const publish = (event: Parameters<typeof applyEvent>[1]) => {
    reply({ runId: run.id, revision: ++run.revision, event })
  }
  try {
    const prepared = await selectOperation(async () => {
      const selected = await conversations.snapshot()
      let target = request.conversationId ? await conversations.get(request.conversationId).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }) : selected.current ? { conversation: selected.current, workspace: selected.workspaces.find((item) => item.id === selected.current!.workspaceId)! } : undefined
      if ([...active.values()].some(item => item !== run && item.conversation?.id === target?.conversation.id && target)) throw new Error('当前对话正在回复。')
      const paused = target?.conversation.turns.at(-1)
      const resume = request.resumeTaskId !== undefined
      if (resume && (!paused?.task || paused.task.id !== request.resumeTaskId || paused.task.state !== 'paused' || !paused.researchCheckpoint?.jobs.length)) {
        throw new Error('找不到可恢复的调研任务。')
      }
      if (!resume && paused?.task?.state === 'paused') throw new Error('请先继续或取消已暂停的调研。')
      const message = resume ? paused!.question : request.message
      const feishuOrigin = resume ? paused!.feishuOrigin : request.feishuOrigin
      const rawOptions = chatSendOptionsSchema.parse((resume ? paused!.options : request.options) ?? {})
      const context = dataContextSchema.optional().parse(resume ? paused!.context : request.context)
      const resolved = await attachments.resolve(rawOptions.attachmentIds ?? [])
      const records = resolved.map((attachment) => attachment.record)
      // Validate all submitted inputs before creating a current conversation or locking its workspace.
      const draft = target?.conversation ?? { turns: [] }
      const importedSummaries = await workbooks.listWorkbooks()
      const pendingResources = conversationResources(draft, rawOptions, context, records)
      // Imported workbooks are shared workspace resources. Every conversation can discover them,
      // while the Agent still chooses which sheets and ranges to query.
      pendingResources.workbookIds = [...new Set([...importedSummaries.map((summary) => summary.fileId), ...pendingResources.workbookIds])]
      const available = await attachments.available(pendingResources.attachmentIds)
      const availableStore = createAvailableWorkbookStore(workbooks, available, pendingResources.workbookIds)
      const references = await prepareReferences(availableStore, rawOptions.references ?? [], context)
      const options: ChatSendOptions = { ...rawOptions, references }
      const resources = conversationResources(draft, options, context, records)
      resources.workbookIds = [...new Set([...importedSummaries.map((summary) => summary.fileId), ...resources.workbookIds])]
      const summaries = await availableStore.listWorkbooks()
      for (const id of rawOptions.workbookIds ?? []) if (!summaries.some((summary) => summary.fileId === id)) throw new Error('本次选择的工作簿已不可用，请重新选择。')
      const previous = draft.turns.slice(-12)
      const turn: Turn = { runId: request.runId, question: message, answer: '', tools: [], finished: false, context, options, attachments: records,
        task: { id: request.resumeTaskId ?? request.runId, state: 'running', ...(resume ? { canPause: true } : {}) }, feishuOrigin,
        ...(resume ? { researchCheckpoint: structuredClone(paused!.researchCheckpoint) } : {}) }
      const policy = conversationPolicy(resources, summaries, options.webEnabled !== false)
      let sessionId = !resume && 'sessionPolicy' in draft && draft.sessionPolicy === policy ? draft.sessionId : undefined
      // Older conversations used the shared SDK profile. Replay their history on
      // the first isolated run instead of resuming a session absent from this profile.
      if (sessionId && 'id' in draft) {
        try { await access(join(configDir, draft.id)) } catch { sessionId = undefined }
      }
      const availableIds = new Set(available.map((attachment) => attachment.record.id))
      const replayIds = sessionId ? [] : replayImageIds(draft, records).filter((id) => availableIds.has(id))
      const images = replayIds.length ? [...await attachments.resolve(replayIds), ...resolved] : resolved
      controller.signal.throwIfAborted()
      const preferredWorkspace = selected.workspaces.find(workspace => workspace.id === request.workspaceId && workspace.available)
      const { conversation, workspace } = target ?? (request.conversationId
        ? await conversations.beginIndependent(message, preferredWorkspace?.id ?? selected.draftWorkspaceId, request.conversationId)
        : await conversations.begin(message))
      conversation.resources = resources
      conversation.sessionPolicy = policy
      conversation.sessionId = undefined
      if (resume) delete paused!.researchCheckpoint
      conversation.turns = [...conversation.turns.slice(-49), turn]
      await conversations.save(conversation)
      run.conversation = conversation
      publish({ type: 'conversation_started', conversation: conversationSummary(conversation), turn })
      publish({ type: 'message_accepted', attachments: records, options, text: message })
      return { conversation, workspace, turn, available, references, resources, attachedRecords: records, summaries, sessionId, previous, images, options, resume }
    })
    const { conversation, workspace, turn, available, references, resources, attachedRecords: records, summaries, sessionId, previous, images, options, resume } = prepared
    const runConfigDir = join(configDir, conversation.id)
    const checkpoint = turn.researchCheckpoint ?? { jobs: [], corrections: [] }
    const jobs = new ResearchJobs(checkpoint, controller.signal, async () => {
      const first = !turn.researchCheckpoint
      turn.researchCheckpoint = checkpoint
      if (first) turn.task = { ...turn.task!, canPause: true }
      await conversations.save(conversation)
      if (first && !controller.signal.aborted) publish({ type: 'task_state', task: turn.task! })
    }, () => steering.notify('【Lantern 调研系统事件】一批后台调研作业已收尾。调用 research_jobs 查看状态和结果，再按用户最新要求继续。'))
    try {
      await mkdir(runConfigDir, { recursive: true })
      controller.signal.throwIfAborted()
      const emit = (event: Parameters<typeof applyEvent>[1]) => {
        applyEvent(turn, event); publish(event)
        if (event.type === 'steering' && event.message.status === 'received') {
          checkpoint.corrections.push(event.message.text)
        }
        // A failed steering delivery means the card reply never reached the model; let it be answered again.
        if (event.type === 'steering' && event.message.status === 'failed') {
          const card = conversation.turns.flatMap((turn) => turn.channelRecoveries ?? []).find((card) => card.responseId === event.message.id)
          if (card) { card.submitted = false; publish({ type: 'channel_recovery', card: structuredClone(card) }) }
        }
      }
      emitSteering = emit
      for (const message of steering.messages.values()) emit({ type: 'steering', message })
      run.emit = emit
      run.ready = true
      const publishing = createArtifactTools({ store: artifacts, scope: { workspaceId: workspace.id, runId: request.runId, conversationId: conversation.id }, cwd: workspace.path,
        allowedRoots: [workspace.path, ...available.map((attachment) => dirname(attachment.path))], emit, signal: controller.signal })
      const attachedIds = new Set(available.flatMap((attachment) => attachment.workbook ? [attachment.workbook.summary.fileId] : []))
      const questions = !turn.feishuOrigin && !request.feishuContext ? new UserQuestions(controller.signal, emit) : undefined
      if (questions) run.questions = questions
      conversation.sessionId = await runAgent({
        sessionId, workspace: workspace.path, configDir: runConfigDir, controller, previous, message: turn.question, steering, researchJobs: jobs, researchOnly: resume, resumeResearch: resume,
        askUserQuestion: questions ? (input) => questions.ask(input) : undefined,
        references, attachments: images, availableAttachments: available, availableReferences: resources.references, workbookIds: resources.workbookIds,
        webEnabled: options.webEnabled !== false, workbooks, extraTools: publishing.tools, research, dataRegistry: publishing.registry, feishuContext: request.feishuContext,
        workbookPaths: Object.fromEntries(Object.entries(workbookPaths(references, records, summaries.map((summary) => summary.fileId))).filter(([id]) => !attachedIds.has(id) && summaries.some((summary) => summary.fileId === id))),
        emit,
      })
      controller.signal.throwIfAborted()
      await jobs.drain()
      controller.signal.throwIfAborted()
      turn.finished = true
      turn.task = { id: turn.task!.id, state: 'succeeded' }
    } catch (error) {
      if (!controller.signal.aborted) controller.abort(error)
      const requested = run.pausing ? 'paused' : run.cancelling ? 'cancelled' : 'failed'
      let checkpointError: unknown
      try { await jobs.drain() } catch (failure) { checkpointError = failure }
      if (requested === 'paused' && !checkpointError) {
        turn.finished = true
      } else {
        turn.error = checkpointError instanceof Error ? checkpointError.message : controller.signal.reason instanceof Error ? controller.signal.reason.message : 'Agent 执行失败。'
      }
      turn.task = { id: turn.task!.id, state: checkpointError ? 'failed' : requested }
      completeInterruptedTools(turn)
    }
    if (turn.task?.state !== 'paused') delete turn.researchCheckpoint
    if (resume && turn.task?.state === 'failed') {
      // Keep the original checkpoint available when a resume fails (for example, provider unavailable).
      turn.task = { id: turn.task!.id, state: 'paused' }
      turn.researchCheckpoint = checkpoint
    }
    try { await conversations.save(conversation) } catch (error) {
      turn.finished = false
      if (turn.task) turn.task = { id: turn.task.id, state: 'failed' }
      turn.error = error instanceof Error ? error.message : '无法保存对话结果。'
      throw error
    }
    if (turn.error) throw new Error(turn.error)
  } finally {
    run.questions?.close('本轮对话已结束，问题已关闭。')
    steering.close(controller.signal.aborted ? '已停止回复，消息未确认接入。' : undefined)
    active.delete(request.runId)
    const conversation = run.conversation
    const turn = conversation?.turns.at(-1)
    if (conversation && turn?.runId === run.id) {
      publish({ type: 'conversation_finished', conversation: conversationSummary(conversation), turn })
    }
    finish()
  }
}

async function answerQuestion(raw: UserQuestionAnswerCommand) {
  const input = userQuestionAnswerCommandSchema.parse(raw)
  const run = active.get(input.runId)
  if (!run || !run.ready || run.controller.signal.aborted) throw new Error('这个问题已经结束，请继续当前对话。')
  if (!run.questions) throw new Error('当前任务没有等待回答的问题。')
  run.questions.answer(input.cardId, input.answers)
}

async function respondChannel(raw: ChannelResponse) {
  if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
  const responseToken = Symbol()
  respondingChannel = responseToken
  try {
    const input = channelResponseSchema.parse(raw)
    const running = active.get(input.runId)
    if (input.mode === 'steer' && (!running || !running.ready || running.controller.signal.aborted)) throw new Error('原任务已结束，请再次点击发送以继续。')
    if (input.mode === 'followup' && [...active.values()].some((run) => run.conversation?.id === input.conversationId)) throw new Error('助手正在执行其他任务，请稍后发送。')
    const snapshot = await conversations.snapshot()
    const conversation = running?.conversation ?? snapshot.current
    if (!conversation || snapshot.current?.id !== input.conversationId || conversation.id !== input.conversationId) throw new Error('这张卡片不属于当前对话。')
    const turn = conversation.turns.find((turn) => turn.channelRecoveries?.some((card) => card.id === input.cardId))
    const card = turn?.channelRecoveries?.find((card) => card.id === input.cardId)
    if (!turn || !card) throw new Error('登录卡片已过期，请重新查询。')
    if (card.responseId === input.responseId) return
    if (card.submitted) throw new Error('该回复已发送，请等待助手处理。')
    const publish = () => {
      if (running && active.get(input.runId) === running && conversation.turns.at(-1) === turn) running.emit?.({ type: 'channel_recovery', card })
      else reply({ runId: input.runId, event: { type: 'channel_recovery', card: structuredClone(card) } })
    }
    // Submission consumes the prompt; authentication is a separate result.
    // Publish before the browser probe so its queue never keeps the old card open.
    card.responseId = input.responseId
    card.submitted = true
    let deliveryAccepted = false
    publish()
    try {
      await conversations.save(conversation)
      if (input.choice === 'check') {
        try {
          const status = await research.command({ method: 'check', source: card.source })
          const channel = status.channels.find((channel) => channel.source === card.source)!
          card.state = channel.state; card.message = channel.message
        } catch (error) {
          const channel = (await research.status()).channels.find((channel) => channel.source === card.source)
          card.state = channel?.state === 'not_configured' ? 'not_configured' : 'unknown'
          card.message = error instanceof Error ? error.message : '检查未完成，请重试。'
        }
      } else if (input.choice === 'skip') { card.state = 'skipped'; card.message = '本次跳过此渠道。' }
      publish()
      // The run may have finished while the browser check was waiting in its queue.
      if (input.mode === 'steer' && (active.get(input.runId) !== running || running!.controller.signal.aborted)) {
        throw new Error('检查已完成，但原任务已结束。请再次点击发送以继续。')
      }
      if ((await conversations.snapshot()).current?.id !== input.conversationId) throw new Error('当前对话已改变，请回到原对话发送。')
      const message = channelResponseText(card, input.choice, input.note)
      if (input.mode === 'steer') {
        running!.steering.submit(input.responseId, message)
        deliveryAccepted = true
        await conversations.save(conversation)
      } else {
        // A deliberate send is required even for a stopped/completed task; no background restart.
        await conversations.save(conversation)
        if (respondingChannel === responseToken) respondingChannel = undefined
        try {
          await send({ id: randomUUID(), action: 'send', runId: input.runId, message,
            options: { webEnabled: conversation.turns.at(-1)?.options?.webEnabled !== false } })
          deliveryAccepted = true
        } catch (error) {
          deliveryAccepted = !!(await conversations.snapshot()).current?.turns.some((entry) => entry.runId === input.runId)
          throw error
        }
      }
    } catch (error) {
      // Restore only an undelivered reply, never a failed login check or accepted AI turn.
      if (!deliveryAccepted) {
        card.submitted = false
        card.responseId = undefined
        publish()
        await conversations.save(conversation)
      }
      throw error
    }
  } finally { if (respondingChannel === responseToken) respondingChannel = undefined }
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
      const running = [...active.values()]
      for (const run of running) {
        if (!run.controller.signal.aborted && taskForRun(run)?.researchCheckpoint?.jobs.length) run.pausing = true
        run.controller.abort(new Error('应用已关闭。'))
      }
      for (const notification of [...notifications.values()]) notification.reject(new Error('应用正在关闭。'))
      await Promise.all([xianyuStore.dispose(), ...running.map(run => run.done), pendingDataWrite, ready.then(() => tasks.shutdown()).catch(() => undefined)])
      await research.dispose()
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
      case 'artifact': reply({ id: data.id, value: await executeArtifact(data.command) }); return
      case 'research': reply({ id: data.id, value: await research.command(researchCommandSchema.parse(data.command)) }); return
      case 'xianyuStore': reply({ id: data.id, value: await xianyuStore.command(data.command) }); return
      case 'history':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (!active.size) await recoverCurrentArtifacts()
          return snapshot()
        }) }); return
      case 'send': await send(data); break
      case 'taskTarget': reply({ id: data.id, value: await taskTarget(data.conversationId) }); return
      case 'cancelPaused': await cancelPaused(data.conversationId, data.taskId); break
      case 'channelResponse': await respondChannel(data.input); break
      case 'answerQuestion': await answerQuestion(data.input); break
      case 'steer': {
        const run = active.get(data.runId)
        const task = run && taskForRun(run)?.task
        if (!run || run.controller.signal.aborted || (task && task.state !== 'running')) throw new Error('当前任务已结束，请将补充内容作为新消息发送。')
        if (!data.references?.length) { run.steering.submit(data.messageId, data.message); break }
        if (!run.ready) throw new Error('助手正在准备本轮任务，请稍后点击引导。')
        const raw = chatSendOptionsSchema.parse({ references: data.references }).references ?? []
        const resources = conversationResources(run.conversation!, { references: raw })
        const available = await attachments.available(resources.attachmentIds)
        const store = createAvailableWorkbookStore(workbooks, available, resources.workbookIds)
        const references = await prepareReferences(store, raw)
        const context = references.length ? await run.steering.prepareReferences?.(references) : undefined
        if (references.length && !context) throw new Error('数据工具正在准备，请稍后重试。')
        run.controller.signal.throwIfAborted()
        run.steering.submit(data.messageId, data.message, references, context)
        run.conversation!.resources = conversationResources(run.conversation!, { references })
        break
      }
      case 'pause': {
        const run = active.get(data.runId)
        const turn = run && taskForRun(run)
        if (!run || !turn?.task?.canPause || run.controller.signal.aborted) throw new Error('当前还没有可以暂停的调研计划。')
        run.pausing = true
        run.emit?.({ type: 'task_state', task: { ...turn.task, state: 'pausing' } })
        run.controller.abort(new Error('调研正在暂停。'))
        break
      }
      case 'cancel': {
        const run = active.get(data.runId)
        if (!run || run.controller.signal.aborted) throw new Error('该轮任务已结束或正在收尾。')
        const turn = taskForRun(run)
        if (turn?.task?.state !== undefined && turn.task.state !== 'running') throw new Error('该轮任务已结束或正在收尾。')
        run.cancelling = true
        if (turn?.task) {
          const task = { id: turn.task.id, state: 'cancelling' as const }
          turn.task = task
          run.emit?.({ type: 'task_state', task })
        }
        run.controller.abort(new Error('已停止回复。'))
        break
      }
      case 'reset':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
          await conversations.newConversation(); return snapshot()
        }) }); return
      case 'selectWorkspace':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
          await conversations.selectWorkspace(data.workspaceId); return snapshot()
        }) }); return
      case 'addWorkspace':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
          await conversations.addWorkspace(data.path); return snapshot()
        }) }); return
      case 'openConversation':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
          await conversations.open(data.conversationId)
          if (![...active.values()].some(run => run.conversation?.id === data.conversationId)) await recoverCurrentArtifacts()
          return snapshot()
        }) }); return
      case 'renameConversation':
        reply({ id: data.id, value: await selectOperation(async () => {
          const title = await conversations.rename(data.conversationId, data.title)
          for (const run of active.values()) {
            if (run.conversation?.id !== data.conversationId) continue
            run.conversation.title = title
            run.conversation.titleSource = 'user'
          }
          return snapshot()
        }) }); return
      case 'deleteConversation':
        reply({ id: data.id, value: await selectOperation(async () => {
          if (respondingChannel) throw new Error('正在处理渠道回复，请稍候。')
          if ([...active.values()].some(run => run.conversation?.id === data.conversationId || run.targetId === data.conversationId)) {
            throw new Error('对话正在执行，停止后可删除。')
          }
          await conversations.delete(data.conversationId)
          await rm(join(configDir, data.conversationId), { recursive: true, force: true }).catch(() => undefined)
          return snapshot()
        }) }); return
      case 'reorderConversations':
        reply({ id: data.id, value: await selectOperation(async () => {
          await conversations.reorder(data.workspaceId, data.conversationIds)
          return snapshot()
        }) }); return
    }
    reply({ id: data.id })
  } catch (error) { reply({ id: data.id, error: error instanceof Error ? error.message : '本地 Agent 请求失败。' }) }
})
