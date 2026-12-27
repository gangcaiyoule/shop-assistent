import type { ChatTaskTarget } from './protocol.js'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell, utilityProcess, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { channelResponseSchema } from './channel-recovery.mjs'
import { userQuestionAnswerCommandSchema } from './user-question-contract.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { DataCommand, Reply, Request, WorkerValue } from './protocol.js'
import type { ChatSnapshot } from './chat-contract.js'
import type { AttachmentRecord } from './attachment-contract.js'
import { attachmentCommandSchema } from './attachment-contract.js'
import { cellValueSchema, chatSendOptionsSchema, dataContextSchema, rangeAddressSchema, sheetFiltersSchema } from './context-contract.js'
import { taskCommandSchema } from './task-service.mjs'
import { systemProxyEnvironment } from './network-environment.mjs'
import { artifactCommandSchema, type ArtifactPreview, type OutputArtifact } from './artifact-contract.js'
import { connectedResearchSources, researchCommandSchema } from './research-contract.js'
import { isPlaywrightSource, sourceLabels } from './research-sources.js'
import { openResearchBrowser } from './research-browser.mjs'
import { gudongCommandSchema } from './gudong-contract.js'
import { FeishuChannel } from './feishu/channel.mjs'
import { FeishuConfigStore } from './feishu/config.mjs'
import { renderPicturePng } from './feishu/picture-render.mjs'
import { createSdkTransport } from './feishu/transport.mjs'
import { FeishuThreadStore } from './feishu/thread-store.mjs'
import { FeishuTicketStore } from './feishu/ticket-store.mjs'
import { createPromptEvaluator } from './feishu/evaluator.mjs'
import type { FeishuStatus } from './feishu/contract.js'
import type { TaskDefinition, TaskNotification, TaskRun } from './task-contract.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const page = resolve(root, 'frontend/dist/index.html')
let window: BrowserWindow | undefined
let worker: ReturnType<typeof utilityProcess.fork> | undefined
let feishu: FeishuChannel | undefined
let quitting = false
let workerEnvironment: NodeJS.ProcessEnv | undefined
const pending = new Map<string, { resolve: (value: WorkerValue) => void; reject: (error: Error) => void }>()

const id = z.string().min(1).max(128)
const sheetRef = z.object({ fileId: id, sheetId: id })
const rangeAddress = rangeAddressSchema
const cellValue = cellValueSchema
const sheetFilters = sheetFiltersSchema.optional()
const sheetOptions = z.object({ sheetId: id, headerRow: z.number().int().min(1).max(1_048_576) })
const dataRequest = z.discriminatedUnion('method', [
  z.object({ method: z.literal('saveSheet'), input: sheetRef.extend({ revision: z.string().regex(/^[a-f0-9]{64}$/), edits: z.array(z.object({ row: z.number().int().positive(), columnId: z.string().regex(/^[A-Z]{1,3}$/), value: cellValue })).min(1).max(1000) }) }),
  z.object({ method: z.literal('pickWorkbook') }),
  z.object({ method: z.literal('listWorkbooks') }),
  z.object({ method: z.literal('previewSheet'), input: sheetOptions.extend({ previewId: id }) }),
  z.object({ method: z.literal('commitImport'), input: z.object({ previewId: id, sheets: z.array(sheetOptions).min(1).max(256) }) }),
  z.object({ method: z.literal('discardPreview'), input: z.object({ previewId: id }) }),
  z.object({ method: z.literal('readSheetPage'), input: sheetRef.extend({
    includeSummary: z.boolean().optional(), filters: sheetFilters, offset: z.number().int().min(0).max(1_048_575), limit: z.number().int().min(1).max(200),
  }) }),
  z.object({ method: z.literal('readRange'), input: sheetRef.extend({ range: rangeAddress }) }),
  z.object({ method: z.literal('dashboard') }),
])

function startWorker() {
  const profile = app.getPath('userData')
  const runner = utilityProcess.fork(resolve(root, 'desktop-dist/worker.mjs'), [profile], {
    cwd: profile,
    serviceName: '店知 Agent',
    env: workerEnvironment,
  })
  runner.on('message', (reply: Reply) => {
    feishu?.handleWorkerReply(reply)
    if ('taskEvent' in reply) {
      if (window && !window.isDestroyed()) window.webContents.send('task:event', reply.taskEvent)
      return
    }
    if ('notification' in reply) {
      void deliverNotification(runner, reply)
      return
    }
    if ('event' in reply) {
      if (window && !window.isDestroyed()) window.webContents.send('chat:event', reply.runId, reply.event, reply.revision)
      return
    }
    const request = pending.get(reply.id)
    pending.delete(reply.id)
    if (reply.error) request?.reject(new Error(reply.error))
    else request?.resolve(reply.value)
  })
  runner.on('exit', () => {
    if (worker !== runner) return
    worker = undefined
    for (const request of pending.values()) request.reject(new Error('本地 Agent 已退出，请重试。'))
    pending.clear()
  })
  return runner
}

async function resolveWorkerEnvironment() {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const routes = await Promise.race([
      Promise.all([
        session.defaultSession.resolveProxy('https://api.anthropic.com/api/web/domain_info?domain=example.com'),
        session.defaultSession.resolveProxy('https://example.com/'),
        session.defaultSession.resolveProxy(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/'),
      ]),
      new Promise<undefined>((resolve) => { timeout = setTimeout(() => resolve(undefined), 3_000) }),
    ])
    if (routes) return { ...process.env, ...systemProxyEnvironment(process.env, { preflight: routes[0], publicWeb: routes[1], model: routes[2] }) }
  } catch { /* An unavailable system proxy resolver does not prevent local features. */ }
  finally { clearTimeout(timeout) }
  return { ...process.env }
}

function showDesktopNotification(notification: TaskNotification): Promise<{ delivered: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve(error ? { delivered: false, error } : { delivered: true })
    }
    if (!Notification.isSupported()) { finish('当前系统不支持桌面通知，请在定时任务中查看执行结果。'); return }
    try {
      const item = new Notification({ title: notification.title, body: notification.body })
      item.once('show', () => finish())
      item.once('failed', (_event, error) => finish(error || '系统未能显示桌面通知。'))
      item.on('click', () => {
        if (!window || window.isDestroyed()) createWindow()
        if (window?.isMinimized()) window.restore()
        window?.show()
        window?.focus()
      })
      timeout = setTimeout(() => finish('系统未确认通知显示，请在定时任务中查看执行结果。'), 8_000)
      item.show()
    } catch (error) { finish(error instanceof Error ? error.message : '桌面通知发送失败。') }
  })
}

/** A run counts as notified when either channel delivered it. */
async function deliverNotification(runner: ReturnType<typeof utilityProcess.fork>, reply: Extract<Reply, { notificationId: string }>) {
  const remoteAttempt = feishu
    ? feishu.notifyTask(reply.notification).catch((error): { delivered: boolean; error?: string } =>
      ({ delivered: false, error: error instanceof Error ? error.message : '飞书通知发送失败。' }))
    : Promise.resolve<{ delivered: boolean; error?: string }>({ delivered: false })
  const [desktop, remote] = await Promise.all([showDesktopNotification(reply.notification), remoteAttempt])
  const error = desktop.delivered || remote.delivered ? undefined : (remote.error ?? desktop.error ?? '通知未送达。')
  if (worker === runner) runner.postMessage({ action: 'notificationResult', id: reply.notificationId, error })
}

function publishFeishuStatus(status: FeishuStatus) {
  if (window && !window.isDestroyed()) window.webContents.send('feishu:state', status)
}

function callWorker(request: Request) {
  const runner = worker ??= startWorker()
  return new Promise<WorkerValue>((resolve, reject) => {
    pending.set(request.id, { resolve, reject })
    try {
      runner.postMessage(request)
    } catch (error) {
      pending.delete(request.id)
      reject(error)
    }
  })
}

function senderWindow(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error('无效的桌面请求')
  }
  return window
}

async function handleDataRequest(event: IpcMainInvokeEvent, input: unknown) {
  const owner = senderWindow(event)
  const request = dataRequest.safeParse(input)
  if (!request.success) {
    return { ok: false, error: { code: 'INVALID_RANGE', message: '文件、工作表或数据范围无效。' } }
  }
  try {
    let command: DataCommand
    if (request.data.method === 'pickWorkbook') {
      const picked = await dialog.showOpenDialog(owner, {
        title: '导入 Excel',
        properties: ['openFile'],
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
      })
      const filePath = picked.filePaths[0]
      if (picked.canceled || !filePath) return { ok: true, data: null }
      command = { method: 'pickWorkbook', filePath }
    } else {
      command = request.data
    }
    return await callWorker({ id: randomUUID(), action: 'data', command })
  } catch {
    return { ok: false, error: { code: 'READ_FAILED', message: '本地数据服务暂时不可用，请重试。' } }
  }
}

async function handleAttachmentRequest(event: IpcMainInvokeEvent, input: unknown) {
  const owner = senderWindow(event)
  const command = attachmentCommandSchema.parse(input)
  if (command.method === 'save' || command.method === 'copyImage') {
    const preview = await callWorker({ id: randomUUID(), action: 'attachment', command: { method: 'preview', id: command.id } })
    if (typeof preview !== 'string') throw new Error('图片已不可用，请重新添加。')
    if (command.method === 'copyImage') { copyImage(preview); return }
    const record = await callWorker({ id: randomUUID(), action: 'attachment', command: { method: 'get', id: command.id } }) as AttachmentRecord
    const picked = await dialog.showSaveDialog(owner, { title: '下载图片', defaultPath: basename(record.name) })
    if (picked.canceled || !picked.filePath) return false
    const data = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(preview)
    if (!data) throw new Error('图片格式无效，无法下载。')
    await writeFile(picked.filePath, Buffer.from(data[1], 'base64'))
    return true
  }
  if (command.method !== 'pick') return callWorker({ id: randomUUID(), action: 'attachment', command })
  const picked = await dialog.showOpenDialog(owner, {
    title: '添加图片或 Excel', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片与 Excel', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'xlsx'] }],
  })
  if (picked.canceled) return []
  if (picked.filePaths.length > 12) throw new Error('每次最多添加 12 个附件。')
  const records: AttachmentRecord[] = []
  try {
    // Read one bounded file at a time; a multi-selection never creates an unbounded IPC payload.
    for (const path of picked.filePaths) {
      const value = await callWorker({ id: randomUUID(), action: 'attachment', command: { method: 'addFile', path } })
      records.push(value as AttachmentRecord)
    }
    return records
  } catch (error) {
    for (const record of records) await callWorker({ id: randomUUID(), action: 'attachment', command: { method: 'remove', id: record.id } }).catch(() => undefined)
    throw error
  }
}

function copyImage(dataUrl: string) {
  const image = nativeImage.createFromDataURL(dataUrl)
  if (image.isEmpty()) throw new Error('图片无法解码，未能复制。')
  clipboard.writeImage(image)
}

async function handleArtifactRequest(event: IpcMainInvokeEvent, input: unknown) {
  const owner = senderWindow(event)
  const command = artifactCommandSchema.parse(input)
  if (command.method === 'copyImage') {
    const preview = await callWorker({ id: randomUUID(), action: 'artifact', command: { method: 'preview', id: command.id } }) as ArtifactPreview | null
    if (!preview) throw new Error('图片已不可用，请重新生成。')
    copyImage(preview.dataUrl)
    return
  }
  if (!['open', 'reveal', 'save'].includes(command.method)) return callWorker({ id: randomUUID(), action: 'artifact', command })
  if (!('id' in command)) throw new Error('产物编号无效。')
  const resolved = await callWorker({ id: randomUUID(), action: 'artifact', command: { method: 'resolvePath', id: command.id } }) as { path: string; artifact: OutputArtifact }
  if (command.method === 'reveal') { shell.showItemInFolder(resolved.path); return }
  if (command.method === 'open') {
    const error = await shell.openPath(resolved.path)
    if (error) throw new Error('无法打开文件：' + error)
    return
  }
  const picked = await dialog.showSaveDialog(owner, { title: resolved.artifact.kind === 'image' ? '下载图片' : '保存助手生成的文件', defaultPath: basename(resolved.artifact.name) })
  if (picked.canceled || !picked.filePath) return false
  await callWorker({ id: randomUUID(), action: 'artifact', command: { method: 'copyTo', id: command.id, path: picked.filePath } })
  return true
}

function createWindow() {
  window = new BrowserWindow({
    title: 'Lantern',
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 500,
    // The renderer draws its own title bar, so the frame and the native
    // caption are both off. Resize borders and snap still come from thickFrame.
    frame: false,
    backgroundColor: '#ffffff',
    show: true,
    webPreferences: {
      preload: resolve(root, 'desktop-dist/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  const publishFrameState = () => {
    if (!window || window.isDestroyed()) return
    window.webContents.send('frame:state', { maximized: window.isMaximized() })
  }
  window.on('maximize', publishFrameState)
  window.on('unmaximize', publishFrameState)
  window.on('enter-full-screen', publishFrameState)
  window.on('leave-full-screen', publishFrameState)
  const openLink = (url: string) => {
    try { if (['https:', 'http:'].includes(new URL(url).protocol)) void shell.openExternal(url) } catch { /* Invalid URLs are ignored. */ }
  }
  window.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' } })
  window.webContents.on('will-navigate', (event, url) => { event.preventDefault(); openLink(url) })
  window.on('closed', () => { window = undefined })
  void window.loadFile(page)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  void app.whenReady().then(async () => {
    const profile = app.getPath('userData')
    mkdirSync(profile, { recursive: true })
    for (const file of [resolve(profile, '.env'), ...(!app.isPackaged ? [resolve(root, '.env')] : [])]) {
      if (existsSync(file)) process.loadEnvFile(file)
    }
    workerEnvironment = await resolveWorkerEnvironment()
    Menu.setApplicationMenu(null)
    app.setAppUserModelId('com.shop-assistent.desktop')
    const feishuStore = new FeishuConfigStore(resolve(profile, 'feishu-channel.json'), {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value) => safeStorage.encryptString(value).toString('base64'),
      decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
    })
    feishu = new FeishuChannel({
      store: feishuStore,
      threadStore: new FeishuThreadStore(resolve(profile, 'feishu-threads.json')),
      ticketStore: new FeishuTicketStore(resolve(profile, 'feishu-tickets.json')),
      evaluateTask: createPromptEvaluator({ workspace: resolve(profile, 'workspace'), configDir: resolve(profile, 'evaluator-agent-profile'), env: workerEnvironment ?? process.env, logger: (message, error) => console.error(`[飞书] ${message}`, error) }),
      createTransport: createSdkTransport,
      runChat: async (runId, text, conversationId, feishuContext, feishuOrigin) => {
        await callWorker({ id: randomUUID(), action: 'send', runId, message: text, conversationId, feishuContext, feishuOrigin,
          workspaceId: feishu?.status().workspaceId, options: { webEnabled: true } })
      },
      taskTarget: async (conversationId) => await callWorker({ id: randomUUID(), action: 'taskTarget', conversationId }) as ChatTaskTarget | undefined,
      steerRun: (runId, messageId, message) => callWorker({ id: randomUUID(), action: 'steer', runId, messageId, message }).then(() => undefined),
      cancelRun: (runId) => callWorker({ id: randomUUID(), action: 'cancel', runId }).then(() => undefined),
      pauseRun: (runId) => callWorker({ id: randomUUID(), action: 'pause', runId }).then(() => undefined),
      resumeRun: (runId, conversationId, resumeTaskId, feishuContext) => callWorker({ id: randomUUID(), action: 'send', runId,
        conversationId, resumeTaskId, feishuContext, message: '' }).then(() => undefined),
      cancelPaused: (conversationId, taskId) => callWorker({ id: randomUUID(), action: 'cancelPaused', conversationId, taskId }).then(() => undefined),
      listTasks: async () => await callWorker({ id: randomUUID(), action: 'task', command: { method: 'list' } }) as TaskDefinition[],
      runTaskNow: (taskId) => callWorker({ id: randomUUID(), action: 'task', command: { method: 'runNow', id: taskId } }),
      cancelTask: async (taskId) => {
        const runs = await callWorker({ id: randomUUID(), action: 'task', command: { method: 'runs', taskId } }) as TaskRun[]
        const activeRun = runs.find((run) => run.status === 'running' || run.status === 'queued')
        if (!activeRun) throw new Error('这个任务现在没有执行中的记录。')
        await callWorker({ id: randomUUID(), action: 'task', command: { method: 'cancel', runId: activeRun.id } })
      },
      renderPicture: renderPicturePng,
      onStatus: publishFeishuStatus,
      logger: (message, error) => console.error(`[飞书] ${message}`, error instanceof Error ? error.message : error ?? ''),
    })
    const feishuRequest = z.discriminatedUnion('method', [
      z.object({ method: z.literal('status') }),
      z.object({ method: z.literal('save'), input: z.object({
        enabled: z.boolean(),
        appId: z.string().max(64),
        secret: z.string().max(256).optional(),
        workspaceId: z.string().max(128).optional(),
        allowedOpenIds: z.array(z.string().max(128)).max(64).optional(),
      }) }),
      z.object({ method: z.literal('approve'), openId: z.string().max(128) }),
      z.object({ method: z.literal('dismiss'), openId: z.string().max(128) }),
    ])
    ipcMain.handle('feishu:request', async (event, input: unknown) => {
      senderWindow(event)
      const command = feishuRequest.parse(input)
      if (!feishu) throw new Error('飞书服务未启动。')
      if (command.method === 'status') return feishu.status()
      if (command.method === 'save') {
        const workspaceId = command.input.workspaceId?.trim()
        if (workspaceId) {
          const snapshot = await callWorker({ id: randomUUID(), action: 'history' }) as ChatSnapshot
          if (!snapshot.workspaces.some((space) => space.id === workspaceId)) throw new Error('找不到这个工作文件夹。')
        }
        return feishu.save({ ...command.input, workspaceId })
      }
      if (command.method === 'approve') return feishu.approve(command.openId)
      return feishu.dismiss(command.openId)
    })
    void feishu.initialize().catch((error) => {
      console.error('飞书接入启动失败：', error instanceof Error ? error.message : error)
    })
    ipcMain.handle('data:request', handleDataRequest)
    ipcMain.handle('attachment:request', handleAttachmentRequest)
    ipcMain.handle('artifact:request', handleArtifactRequest)
    ipcMain.handle('frame:request', (event, input: unknown) => {
      senderWindow(event)
      const { method } = z.object({ method: z.enum(['state', 'minimize', 'toggleMaximize', 'close']) }).strict().parse(input)
      if (!window || window.isDestroyed()) return { maximized: false }
      if (method === 'minimize') window.minimize()
      else if (method === 'toggleMaximize') { if (window.isMaximized()) window.unmaximize(); else window.maximize() }
      else if (method === 'close') window.close()
      return { maximized: window.isMaximized() }
    })
    ipcMain.handle('research:request', async (event, input: unknown) => {
      senderWindow(event)
      const command = researchCommandSchema.parse(input)
      const result = await callWorker({ id: randomUUID(), action: 'research', command })
      if (command.method === 'openReference' && result && typeof result === 'object' && 'referenceUrl' in result && typeof result.referenceUrl === 'string') {
        const url = new URL(result.referenceUrl)
        if (url.origin === 'https://www.xiaohongshu.com' && /^\/explore\/[a-zA-Z0-9_-]+$/.test(url.pathname) && !url.search) await shell.openExternal(url.href)
      }
      return result
    })
    ipcMain.handle('xianyu-store:request', async (event, input: unknown) => {
      senderWindow(event)
      const command = gudongCommandSchema.parse(input)
      const result = await callWorker({ id: randomUUID(), action: 'xianyuStore', command }) as import('./gudong-contract.js').GudongStatus
      if (command.method === 'openBrowser' && result.sessionUrl) {
        const url = new URL(result.sessionUrl)
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/dianzhi/enter') throw new Error('闲鱼本地工作台地址无效。')
        await shell.openExternal(url.href)
        const { sessionUrl: _sessionUrl, ...status } = result
        return status
      }
      return result
    })
    ipcMain.handle('research:browser', async (event, target: unknown) => {
      senderWindow(event)
      const input = typeof target === 'string' ? { page: target } : target
      const { page, source } = z.object({ page: z.enum(['login', 'extension']), source: z.enum(connectedResearchSources).default('xiaohongshu') }).strict().parse(input)
      if (page === 'login') {
        await callWorker({ id: randomUUID(), action: 'research', command: { method: 'login', source } })
        return
      }
      if (source === 'xiaohongshu' || isPlaywrightSource(source)) throw new Error(sourceLabels[source] + '无需安装浏览器扩展。')
      // Setup pages must remain accessible even when the bridge needs an update.
      await openResearchBrowser(app.getPath('userData'), page, source)
    })
    ipcMain.handle('task:request', (event, input: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'task', command: taskCommandSchema.parse(input) })
    })
    ipcMain.handle('chat:pickWorkspace', async (event) => {
      const owner = senderWindow(event)
      const snapshot = await callWorker({ id: randomUUID(), action: 'history' }) as ChatSnapshot
      if (snapshot.current) throw new Error('对话开始后不能更改工作目录，请新建对话。')
      const selected = snapshot.workspaces.find((item) => item.id === snapshot.draftWorkspaceId)
      const picked = await dialog.showOpenDialog(owner, {
        title: '选择新对话的工作文件夹', defaultPath: selected?.path,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (picked.canceled || !picked.filePaths[0]) return null
      return callWorker({ id: randomUUID(), action: 'addWorkspace', path: picked.filePaths[0] })
    })
    for (const action of ['selectWorkspace', 'openConversation'] as const) {
      ipcMain.handle(`chat:${action}`, (event, targetId: unknown) => {
        senderWindow(event)
        const target = z.string().min(1).max(128).parse(targetId)
        return callWorker(action === 'selectWorkspace'
          ? { id: randomUUID(), action, workspaceId: target }
          : { id: randomUUID(), action, conversationId: target })
      })
    }
    ipcMain.handle('chat:renameConversation', (event, conversationId: unknown, title: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'renameConversation',
        conversationId: z.string().min(1).max(128).parse(conversationId), title: z.string().max(1000).parse(title) })
    })
    ipcMain.handle('chat:deleteConversation', (event, conversationId: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'deleteConversation', conversationId: z.string().min(1).max(128).parse(conversationId) })
    })
    ipcMain.handle('chat:reorderConversations', (event, workspaceId: unknown, conversationIds: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'reorderConversations',
        workspaceId: z.string().min(1).max(128).parse(workspaceId),
        conversationIds: z.array(z.string().min(1).max(128)).max(5000).parse(conversationIds) })
    })
    ipcMain.handle('chat:steer', (event, runId: unknown, messageId: unknown, message: unknown, references: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'steer', runId: z.uuid().parse(runId), messageId: z.uuid().parse(messageId),
        message: z.string().trim().min(1).max(2000).refine((text) => Array.from(text).length <= 1000 && !text.includes('\0')).parse(message), references: chatSendOptionsSchema.parse({ references }).references })
    })
    ipcMain.handle('chat:pause', (event, runId: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'pause', runId: z.uuid().parse(runId) })
    })
    ipcMain.handle('chat:resume', (event, conversationId: unknown, taskId: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'send', runId: randomUUID(), conversationId: z.uuid().parse(conversationId),
        resumeTaskId: z.uuid().parse(taskId), message: '' })
    })
    ipcMain.handle('chat:cancelPaused', (event, conversationId: unknown, taskId: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'cancelPaused', conversationId: z.uuid().parse(conversationId), taskId: z.uuid().parse(taskId) })
    })
    ipcMain.handle('chat:channelResponse', (event, input: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'channelResponse', input: channelResponseSchema.parse(input) })
    })
    ipcMain.handle('chat:answerQuestion', (event, input: unknown) => {
      senderWindow(event)
      return callWorker({ id: randomUUID(), action: 'answerQuestion', input: userQuestionAnswerCommandSchema.parse(input) })
    })
    for (const action of ['history', 'reset', 'send', 'cancel'] as const) {
      ipcMain.handle(`chat:${action}`, (event, runId?: unknown, message?: unknown, dataContext?: unknown, sendOptions?: unknown) => {
        senderWindow(event)
        const id = randomUUID()
        if (action === 'history' || action === 'reset') return callWorker({ id, action })
        if (typeof runId !== 'string' || !/^[\da-f-]{36}$/i.test(runId)) throw new Error('无效的运行编号')
        if (action === 'cancel') return callWorker({ id, action, runId })
        if (typeof message !== 'string') throw new Error('无效的消息')
        const text = message.trim()
        const options = chatSendOptionsSchema.optional().safeParse(sendOptions)
        if (!options.success) throw new Error('引用或附件无效，请重新选择。')
        if (Array.from(text).length > 1000 || text.includes('\0')) throw new Error('问题不能超过 1000 字。')
        const context = dataContextSchema.optional().safeParse(dataContext)
        if (!context.success) throw new Error('数据选区无效。')
        if (!text && !context.data && !options.data?.references?.length && !options.data?.attachmentIds?.length) throw new Error('请填写问题或添加附件、数据引用。')
        return callWorker({ id, action, runId, message: text || '请分析附上的图片、文件或数据。', context: context.data, options: options.data })
      })
    }
    createWindow()
    // Restore scheduling even when the user never opens the task page.
    void callWorker({ id: randomUUID(), action: 'history' }).catch((error) => {
      console.error('本地服务启动失败：', error instanceof Error ? error.message : '未知错误')
    })
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    void feishu?.shutdown()
    if (!worker || quitting) return
    event.preventDefault()
    quitting = true
    // Let the worker abort the SDK tree before terminating the worker itself.
    const fallback = setTimeout(() => { worker?.kill(); app.quit() }, 10_000)
    void callWorker({ id: randomUUID(), action: 'shutdown' }).catch(() => undefined).finally(() => {
      clearTimeout(fallback)
      worker?.kill()
      app.quit()
    })
  })
}
