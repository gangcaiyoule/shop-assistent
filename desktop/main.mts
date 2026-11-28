import { app, BrowserWindow, ipcMain, Menu, utilityProcess } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Reply, Request, Turn } from './protocol.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const page = resolve(root, 'frontend/dist/index.html')
let window: BrowserWindow | undefined
let worker: ReturnType<typeof utilityProcess.fork> | undefined
const pending = new Map<string, { resolve: (value: Turn[] | undefined) => void; reject: (error: Error) => void }>()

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
  return new Promise<Turn[] | undefined>((resolve, reject) => {
    pending.set(request.id, { resolve, reject })
    try {
      runner.postMessage(request)
    } catch (error) {
      pending.delete(request.id)
      reject(error)
    }
  })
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
    for (const file of [resolve(profile, '.env'), ...(!app.isPackaged ? [resolve(root, 'agent/.env')] : [])]) {
      if (existsSync(file)) process.loadEnvFile(file)
    }
    Menu.setApplicationMenu(null)
    for (const action of ['history', 'reset', 'send', 'cancel'] as const) {
      ipcMain.handle(`chat:${action}`, (event, runId?: unknown, message?: unknown) => {
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
          throw new Error('无效的桌面请求')
        }
        const id = randomUUID()
        if (action === 'history' || action === 'reset') return callWorker({ id, action })
        if (typeof runId !== 'string' || !/^[\da-f-]{36}$/i.test(runId)) throw new Error('无效的运行编号')
        if (action === 'cancel') return callWorker({ id, action, runId })
        if (typeof message !== 'string') throw new Error('无效的消息')
        const text = message.trim()
        if (!text || Array.from(text).length > 1000 || text.includes('\0')) throw new Error('问题长度应为 1 至 1000 字')
        return callWorker({ id, action, runId, message: text })
      })
    }
    createWindow()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => worker?.kill())
}
