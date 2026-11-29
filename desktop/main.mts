import { app, BrowserWindow, dialog, ipcMain, Menu, utilityProcess, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { DataCommand, Reply, Request, WorkerValue } from './protocol.js'
import type { ChatSnapshot } from './chat-contract.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const page = resolve(root, 'frontend/dist/index.html')
let window: BrowserWindow | undefined
let worker: ReturnType<typeof utilityProcess.fork> | undefined
let quitting = false
const pending = new Map<string, { resolve: (value: WorkerValue) => void; reject: (error: Error) => void }>()

const id = z.string().min(1).max(128)
const sheetRef = z.object({ fileId: id, sheetId: id })
const rangeAddress = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/i)
const cellValue = z.union([z.string().max(32767), z.number(), z.boolean(), z.null()])
const filterColumn = z.string().regex(/^[A-Z]{1,3}$/)
const sheetFilters = z.array(z.discriminatedUnion('op', [
  z.object({ columnId: filterColumn, op: z.enum(['eq', 'neq', 'gte', 'lte', 'contains']), value: cellValue }),
  z.object({ columnId: filterColumn, op: z.literal('in'), value: z.array(cellValue).max(500) }),
])).max(12).optional()
const contextSchema = sheetRef.extend({ range: rangeAddress.optional(), filters: sheetFilters, rowCount: z.number().int().nonnegative().optional() }).optional()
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
])

function startWorker() {
  const profile = app.getPath('userData')
  const runner = utilityProcess.fork(resolve(root, 'desktop-dist/worker.mjs'), [profile], {
    cwd: profile,
    serviceName: '店知 Agent',
  })
  runner.on('message', (reply: Reply) => {
    if ('event' in reply) {
      if (window && !window.isDestroyed()) window.webContents.send('chat:event', reply.runId, reply.event)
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

function createWindow() {
  window = new BrowserWindow({
    title: '店知',
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 500,
    webPreferences: {
      preload: resolve(root, 'desktop-dist/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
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
  void app.whenReady().then(() => {
    const profile = app.getPath('userData')
    mkdirSync(profile, { recursive: true })
    for (const file of [resolve(profile, '.env'), ...(!app.isPackaged ? [resolve(root, '.env')] : [])]) {
      if (existsSync(file)) process.loadEnvFile(file)
    }
    Menu.setApplicationMenu(null)
    ipcMain.handle('data:request', handleDataRequest)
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
    for (const action of ['history', 'reset', 'send', 'cancel'] as const) {
      ipcMain.handle(`chat:${action}`, (event, runId?: unknown, message?: unknown, dataContext?: unknown) => {
        senderWindow(event)
        const id = randomUUID()
        if (action === 'history' || action === 'reset') return callWorker({ id, action })
        if (typeof runId !== 'string' || !/^[\da-f-]{36}$/i.test(runId)) throw new Error('无效的运行编号')
        if (action === 'cancel') return callWorker({ id, action, runId })
        if (typeof message !== 'string') throw new Error('无效的消息')
        const text = message.trim()
        if (!text || Array.from(text).length > 1000 || text.includes('\0')) throw new Error('问题长度应为 1 至 1000 字')
        const context = contextSchema.safeParse(dataContext)
        if (!context.success) throw new Error('数据选区无效。')
        return callWorker({ id, action, runId, message: text, context: context.data })
      })
    }
    createWindow()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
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
