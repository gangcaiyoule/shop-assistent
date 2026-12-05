import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gudongCommandSchema, type GudongStatus } from './gudong-contract.js'

const VERSION = '7dd6fc253b9c0e6dda3eca46fce9a9adfdebc9b8'
const ROOT = fileURLToPath(new URL('../', import.meta.url))

async function availablePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}

export function createGudongRuntime(profile: string, options: { root?: string; startupTimeoutMs?: number } = {}) {
  const root = resolve(options.root ?? ROOT)
  const directory = join(profile, 'gudong-xianyu')
  const logPath = join(directory, 'service.log')
  const managedEnvironment = join(directory, 'venv')
  const developmentEnvironment = join(root, '.gudong-venv')
  const environment = () => existsSync(join(managedEnvironment, 'dianzhi-ready.json')) ? managedEnvironment : developmentEnvironment
  const python = () => join(environment(), process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const installed = () => existsSync(join(environment(), 'dianzhi-ready.json')) && existsSync(python())
  let state: GudongStatus['state'] = 'stopped'
  let message = '启动服务后，在工作台添加闲鱼账号并配置回复与发货。'
  let child: ChildProcess | undefined, origin: string | undefined, control: string | undefined
  let disposed = false, epoch = 0
  let pending: Promise<void> = Promise.resolve()
  let actionQueue: Promise<unknown> = Promise.resolve()
  const closedLogs = new WeakMap<ChildProcess, Promise<void>>()

  function status(): GudongStatus {
    return { state: state === 'stopped' && !installed() ? 'not-installed' : state, installed: installed(), message, version: VERSION.slice(0, 7), dataDirectory: directory, ...(state === 'running' ? { url: origin } : {}) }
  }
  async function request(path: string, method = 'GET') {
    if (!origin || !control) throw new Error('闲鱼服务尚未启动。')
    // Local calls must never inherit the system/model gateway proxy.
    const response = await fetch(origin + path, { method, headers: { 'x-dianzhi-control': control }, signal: AbortSignal.timeout(4000), redirect: 'error' })
    if (!response.ok) throw new Error('闲鱼本地服务暂时不可用，请重新启动。')
    return response.json()
  }
  function launch(executable: string, args: string[], env: NodeJS.ProcessEnv, cwd = directory) {
    const log = createWriteStream(logPath, { flags: 'a', mode: 0o600 })
    const process = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    closedLogs.set(process, new Promise<void>(resolve => log.once('close', resolve)))
    process.stdout?.pipe(log, { end: false }); process.stderr?.pipe(log, { end: false })
    process.once('close', () => log.end())
    process.once('error', () => { log.end(); if (child === process) { state = 'error'; message = '无法启动闲鱼服务，请重新准备运行环境。' } })
    return process
  }
  async function terminate(process: ChildProcess) {
    if (process.exitCode !== null || process.signalCode !== null || !process.pid) return
    const exited = new Promise<void>(resolve => { process.once('exit', () => resolve()); process.once('error', () => resolve()) })
    if (globalThis.process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(process.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      await new Promise<void>(resolve => { killer.once('exit', () => resolve()); killer.once('error', () => resolve()) })
    } else process.kill('SIGTERM')
    await Promise.race([exited, delay(4000)])
  }
  async function stop() {
    epoch++
    if (state === 'running') await request('/dianzhi/shutdown', 'POST').catch(() => undefined)
    const previous = child
    if (previous) {
      if (previous.exitCode === null && previous.signalCode === null) {
        await Promise.race([new Promise<void>(resolve => previous.once('exit', () => resolve())), delay(2500)])
        await terminate(previous)
      }
      if (child === previous) child = undefined
      await Promise.race([closedLogs.get(previous), delay(4000)])
    }
    await pending
    origin = undefined; control = undefined
    state = 'stopped'; message = '服务已停止，账号不会继续自动回复或发货。'
  }
  function background(task: (generation: number) => Promise<void>) {
    const generation = ++epoch
    pending = task(generation).catch(() => {
      if (generation !== epoch) return
      state = 'error'; message = '闲鱼服务启动失败。请重新准备环境；详细日志保存在服务资料目录的 service.log。'
    })
  }
  async function prepare(generation: number) {
    await mkdir(directory, { recursive: true })
    if (disposed || generation !== epoch) return
    const setup = child = launch(process.execPath, [join(root, 'scripts/setup-gudong.mjs'), '--profile', profile], { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' })
    const code = await new Promise<number | null>((resolve, reject) => { setup.once('exit', resolve); setup.once('error', reject) })
    if (child === setup) child = undefined
    if (generation !== epoch) return
    if (code !== 0 || !installed()) throw new Error('setup failed')
    state = 'stopped'; message = '运行环境已准备好，可以启动闲鱼工作台。'
  }
  async function start(generation: number) {
    await mkdir(directory, { recursive: true })
    const source = join(directory, 'source', VERSION)
    const marker = join(source, '.dianzhi-source-ready')
    if (!existsSync(marker)) {
      await cp(join(root, 'vendor/gudong-xianyu'), source, { recursive: true, filter: file => !file.split(/[\\/]/).includes('__pycache__') })
      await writeFile(marker, VERSION)
    }
    if (disposed || generation !== epoch) return
    const port = await availablePort()
    if (disposed || generation !== epoch) return
    control = randomBytes(32).toString('hex'); origin = 'http://127.0.0.1:' + port
    const runtime = JSON.parse(await readFile(join(environment(), 'dianzhi-ready.json'), 'utf8')) as { node: string }
    const env = { ...process.env, PATH: dirname(runtime.node) + (process.platform === 'win32' ? ';' : ':') + (process.env.PATH ?? ''), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', DB_PATH: join(directory, 'data/xianyu_data.db'), SQL_LOG_ENABLED: 'false', DIANZHI_GUDONG_CONTROL: control, DIANZHI_GUDONG_PARENT: String(process.pid), PLAYWRIGHT_NODEJS_PATH: runtime.node }
    delete (env as NodeJS.ProcessEnv).COOKIES_STR
    const service = child = launch(python(), [join(root, 'integrations/gudong/serve.py'), source, String(port)], env, source)
    service.once('exit', () => {
      if (generation === epoch && !disposed) { state = 'error'; origin = undefined; message = '闲鱼服务已退出，请重新启动；详细日志保存在服务资料目录。' }
      if (child === service) child = undefined
    })
    const deadline = Date.now() + (options.startupTimeoutMs ?? 60_000)
    while (generation === epoch && !disposed && service.pid && service.exitCode === null && service.signalCode === null && Date.now() < deadline) {
      try {
        const health = await request('/dianzhi/health')
        if (health.ready && health.commit === VERSION && generation === epoch) { state = 'running'; message = '工作台已就绪。请在账号管理中登录闲鱼，再配置并开启自动回复与发货。'; return }
      } catch { /* Wait for the upstream application and SQLite initialization. */ }
      await delay(250)
    }
    if (generation === epoch && !disposed) { await terminate(service); throw new Error('startup timed out') }
  }
  async function execute(input: unknown): Promise<GudongStatus> {
    const command = gudongCommandSchema.parse(input)
    if (disposed) throw new Error('应用正在退出。')
    switch (command.method) {
      case 'status': return status()
      case 'prepare':
        if (['running', 'starting', 'installing'].includes(state)) return status()
        state = 'installing'; message = '正在准备 Python、后端依赖和登录浏览器，首次准备需要下载文件。'
        background(prepare); return status()
      case 'start':
        if (['running', 'starting', 'installing'].includes(state)) return status()
        if (!installed()) throw new Error('请先准备闲鱼服务运行环境。')
        state = 'starting'; message = '正在启动闲鱼服务…'; background(start); return status()
      case 'stop': await stop(); return status()
      case 'session':
      case 'openBrowser': {
        if (state !== 'running') throw new Error('请先启动闲鱼服务。')
        // The embedded workbench hides upstream's own navigation, so only the
        // iframe session asks for embed mode; the browser escape hatch keeps it.
        const path = command.method === 'session' ? '/dianzhi/session?embed=1' : '/dianzhi/session'
        const result = await request(path, 'POST')
        const url = new URL(result.url)
        if (url.origin !== origin || url.pathname !== '/dianzhi/enter') throw new Error('本地工作台地址无效。')
        return { ...status(), sessionUrl: url.href }
      }
    }
  }
  return {
    command(input: unknown) {
      // Polling is read-only and must remain responsive during setup/shutdown.
      if (gudongCommandSchema.parse(input).method === 'status') return Promise.resolve(status())
      const next = actionQueue.then(() => execute(input)); actionQueue = next.catch(() => undefined); return next
    },
    async dispose() { disposed = true; await actionQueue; await stop() },
  }
}
