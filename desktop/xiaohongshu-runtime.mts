import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { access, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createServer as createHttpServer, type Server } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { McpHttpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { ResearchError } from './research-runtime.mjs'

export const XHS_VERSION = 'v2.8.0-dianzhi.1'
export const XHS_PROFILE = 'xiaohongshu-mcp'
export const XHS_ASSET = 'xiaohongshu-mcp-windows-amd64.exe'
export const XHS_SHA256 = '254a1a390f838bac8c17b5afbd7d629d5a6fd336ccbf2ffec898fd1caab84dd7'
export const XHS_READ_TOOLS = ['check_login_status', 'search_feeds', 'list_feeds', 'get_feed_detail', 'user_profile', 'get_my_profile', 'get_unread_count', 'get_creator_stats', 'get_note_stats']
export const XHS_WRITE_TOOLS = ['publish_content', 'publish_with_video', 'post_comment_to_feed', 'reply_comment_in_feed', 'reply_notification']
export const XHS_AGENT_TOOLS = [...XHS_READ_TOOLS, ...XHS_WRITE_TOOLS, 'list_notifications']
export type XhsResult = { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean; structuredContent?: unknown }

export function xhsError(value: unknown): ResearchError {
  const message = typeof value === 'string' ? value : JSON.stringify(value)
  if (/Failed to get the debug url|\[launcher\]/i.test(message)) return new ResearchError('NEED_SETUP', '小红书专用浏览器未能启动，请重新连接；若仍失败，请重启店知后再试。')
  if (/未登录|请.*登录|not logged|login required/i.test(message)) return new ResearchError('NEED_LOGIN', '小红书需要本人扫码登录，请打开小红书连接。')
  if (/验证码|安全验证|验证后|captcha|security verification/i.test(message)) return new ResearchError('PLATFORM_BLOCKED', '小红书要求安全验证，请在专用浏览器中本人处理。')
  if (/频繁|限流|429|rate.limit/i.test(message)) return new ResearchError('RATE_LIMITED', '小红书暂时限制访问，请稍后再试。')
  return new ResearchError('UPSTREAM_BROKEN', '小红书 MCP 未能完成操作，请检查服务与浏览器。写入操作请先回查结果，不要直接重试。')
}

export function xhsData(result: XhsResult): unknown {
  if (result.isError) throw xhsError(result)
  if (result.structuredContent !== undefined) return result.structuredContent
  const text = result.content?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n') ?? ''
  try { return JSON.parse(text) } catch { throw new ResearchError('UPSTREAM_BROKEN', '小红书 MCP 返回的数据格式异常，未取得可核验资料。') }
}

export async function installXhs(directory: string, _fetcher: typeof fetch = fetch) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new ResearchError('NEED_SETUP', '当前自动安装仅支持 Windows x64。')
  await mkdir(directory, { recursive: true })
  const target = join(directory, XHS_ASSET)
  try {
    if (createHash('sha256').update(await readFile(target)).digest('hex') === XHS_SHA256) return target
  } catch { /* Download the pinned release only when missing. */ }
  throw new ResearchError('NEED_SETUP', '缺少小红书 Windows 兼容程序，请重新安装店知；开发环境请先运行 npm run xhs:install。')
}

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return port
}

/** One owned local process per app profile. No credentials or browser cookies enter the renderer. */
export function xhsStorageDirectory(profile: string) {
  return join(profile, 'research', 'xiaohongshu-mcp')
}

export function createXhsRuntime(profile: string, options: { fetch?: typeof fetch; endpoint?: string; token?: string; startupTimeout?: number; loginTimeout?: number; storageDirectory?: string; seedStorageDirectory?: string } = {}) {
  const request = options.fetch ?? fetch
  const directory = options.storageDirectory ?? xhsStorageDirectory(profile)
  let child: ChildProcess | undefined
  let endpoint: string | undefined = options.endpoint
  const token = options.token ?? randomBytes(32).toString('hex')
  let starting: Promise<void> | undefined
  let disposed = false
  let loginQrCode: string | undefined
  let loginQrExpiresAt: string | undefined
  let enabled = false
  let lastMessage = '连接小红书 MCP 后，由本人扫码登录；无需 OpenCLI 扩展。'
  const configPath = join(directory, 'connection.json')
  let loaded = false
  let retryAfter = 0
  let blocked: ResearchError | undefined
  const references = new Map<string, string>()
  let queue: Promise<unknown> = Promise.resolve()
  let gateway: Server | undefined
  let gatewayUrl: string | undefined
  let gatewayStarting: Promise<void> | undefined
  let connectionController: AbortController | undefined
  let connectionPhase: 'idle' | 'starting' | 'downloading_browser' | 'starting_browser' | 'fetching_qrcode' | 'waiting_scan' | 'failed' | 'cancelled' = 'idle'
  function phase(next: typeof connectionPhase, message: string) { connectionPhase = next; lastMessage = message }

  async function seedStorage() {
    const seed = options.seedStorageDirectory
    if (!seed || seed === directory) return
    try { await access(configPath); return } catch { /* Create an isolated copy on first use. */ }
    await mkdir(directory, { recursive: true })
    for (const name of ['connection.json', 'cookies.json']) {
      try { await copyFile(join(seed, name), join(directory, name)) } catch { /* The source may not have created this file yet. */ }
    }
  }
  async function load() {
    if (loaded) return
    await seedStorage().catch(() => undefined)
    try {
      const saved = JSON.parse(await readFile(configPath, 'utf8'))
      enabled = saved.enabled === true
      if (typeof saved.retryAfter === 'number') retryAfter = saved.retryAfter
    } catch { /* First launch. */ }
    loaded = true
  }
  async function save() {
    await mkdir(directory, { recursive: true })
    const temp = configPath + '.tmp'
    await writeFile(temp, JSON.stringify({ enabled, version: XHS_VERSION, retryAfter }), { mode: 0o600 })
    await rename(temp, configPath)
  }
  function config(): McpHttpServerConfig | undefined {
    if (!endpoint) return undefined
    return { type: 'http', url: gatewayUrl + '/mcp', headers: { Authorization: 'Bearer ' + token }, alwaysLoad: true, timeout: 125_000 }
  }
  async function stop() {
    const owned = child
    child = undefined
    if (!options.endpoint) endpoint = undefined
    if (!owned?.pid || owned.exitCode !== null) return
    if (process.platform === 'win32') await new Promise<void>((resolve) => execFile('taskkill', ['/PID', String(owned.pid), '/T', '/F'], { windowsHide: true }, () => resolve()))
    else owned.kill('SIGTERM')
  }
  async function start(allowInstall = false, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (disposed) throw new ResearchError('CANCELLED', '小红书连接已关闭。')
    if (endpoint) return
    await (starting ??= (async () => {
      await mkdir(directory, { recursive: true })
      const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
      const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      const runtimeBinary = join(directory, XHS_VERSION, XHS_ASSET)
      const candidates = [process.env.SHOP_XHS_MCP_PATH, runtimeBinary, resources && join(resources, 'xiaohongshu', XHS_VERSION, XHS_ASSET), join(project, 'resources', 'xiaohongshu', XHS_VERSION, XHS_ASSET)].filter((p): p is string => !!p)
      let binary: string | undefined
      for (const path of candidates) {
        try {
          await access(path)
          // A developer override is explicit; bundled/downloaded releases must match the pin.
          if (path !== process.env.SHOP_XHS_MCP_PATH && createHash('sha256').update(await readFile(path)).digest('hex') !== XHS_SHA256) continue
          binary = path; break
        } catch { /* Next location. */ }
      }
      if (!binary && allowInstall) binary = await installXhs(join(directory, XHS_VERSION), request)
      if (!binary) throw new ResearchError('NEED_SETUP', '小红书 MCP 尚未安装，请在小红书连接中点击“连接并扫码登录”。')
      // Run the verified release from the writable app profile. On Windows,
      // launching directly from a resource directory can prevent Chromium starting.
      if (binary !== process.env.SHOP_XHS_MCP_PATH && binary !== runtimeBinary) {
        await mkdir(dirname(runtimeBinary), { recursive: true })
        await copyFile(binary, runtimeBinary)
        if (createHash('sha256').update(await readFile(runtimeBinary)).digest('hex') !== XHS_SHA256) throw new ResearchError('NEED_SETUP', '小红书兼容程序复制校验失败，请重新连接。')
        binary = runtimeBinary
      }
      const port = await freePort()
      const address = 'http://127.0.0.1:' + port
      const env = { ...process.env }
      for (const key of Object.keys(env)) if (/ANTHROPIC|OPENAI|API_KEY|AUTH_TOKEN|COOKIE|ELECTRON_RUN_AS_NODE/i.test(key)) delete env[key]
      env.AUTH_TOKEN = token
      env.COOKIES_PATH = join(directory, 'cookies.json')
      const owned = child = spawn(binary, ['-headless=false', '-port=127.0.0.1:' + port], { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      // Translate known milestones only. Never send raw upstream logs, URLs or account data to the UI.
      const milestone = (chunk: Buffer) => {
        const line = chunk.toString()
        if (/首次运行.*下载内置浏览器/.test(line)) phase('downloading_browser', '正在下载小红书专用浏览器，首次约 190MB…')
        else if (/解压内置浏览器/.test(line)) phase('downloading_browser', '正在解压小红书专用浏览器…')
        else if (/fingerprint enabled/.test(line)) phase('starting_browser', '正在启动小红书专用浏览器…')
        else if (/UA coherence/.test(line)) phase('fetching_qrcode', '浏览器已启动，正在访问小红书获取二维码…')
      }
      owned.stdout?.on('data', milestone); owned.stderr?.on('data', milestone)
      let failed = false
      owned.once('error', () => { failed = true })
      owned.once('exit', () => { if (child === owned) { child = undefined; endpoint = undefined; lastMessage = '小红书 MCP 已退出，请重新连接。' } })
      const deadline = Date.now() + (options.startupTimeout ?? 180_000)
      try {
        while (Date.now() < deadline) {
          signal?.throwIfAborted()
          if (disposed || failed || owned.exitCode !== null) break
          try {
            const result = await request(address + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), signal: AbortSignal.timeout(1500) })
            const body = await result.json() as { result?: { tools?: unknown[] } }
            if (result.ok && Array.isArray(body.result?.tools)) { endpoint = address; lastMessage = '小红书 MCP 已连接，登录状态待检查。'; return }
          } catch { /* Browser bootstrap can take time on first run. */ }
          await delay(400)
        }
        throw new ResearchError('NEED_SETUP', '小红书 MCP 未能启动。首次运行会下载专用浏览器，请检查网络后重新连接。')
      } catch (error) { await stop(); throw error }
    })().finally(() => { starting = undefined }))
  }
  async function rpc(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    await start()
    try {
      const name = (params as { name?: string })?.name
      const timeout = name === 'get_login_qrcode' ? options.loginTimeout ?? 45_000 : 120_000
      const response = await request(endpoint + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) })
      if (!response.ok) throw new Error('transport')
      const body = await response.json() as { result?: unknown; error?: unknown }
      if (body.error || body.result === undefined) throw new Error('protocol')
      return body.result
    } catch {
      // A cancelled HTTP request alone cannot guarantee that the upstream browser
      // has stopped. Terminate only our owned process tree before releasing work.
      if (!options.endpoint) await stop()
      const write = method === 'tools/call' && XHS_WRITE_TOOLS.includes((params as { name?: string })?.name ?? '')
      if (signal?.aborted) throw new ResearchError('CANCELLED', write ? '小红书写入已停止，结果待核实；请先回查再决定是否重试。' : '小红书连接操作已取消。')
      throw new ResearchError('TIMEOUT', write ? '小红书写入响应超时，结果待核实；请先回查，不要直接重试。' : (params as { name?: string })?.name === 'get_login_qrcode' ? '获取小红书登录二维码超时。浏览器启动或页面加载未完成，可以重新连接；本次没有发布内容。' : '小红书 MCP 读取或连接超时，请检查服务后重试。')
    }
  }
  async function call(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<XhsResult> {
    const operation = queue.then(async () => {
      signal?.throwIfAborted()
      await load()
      if (retryAfter > Date.now()) throw new ResearchError('RATE_LIMITED', '小红书仍在限流冷却期，请稍后再试。')
      if (blocked && !['check_login_status', 'get_login_qrcode'].includes(name)) throw blocked
      try {
        const result = await rpc('tools/call', { name, arguments: args }, signal) as XhsResult
        if (result.isError) throw xhsError(result)
        return result
      } catch (error) {
        if (error instanceof ResearchError) {
          if (['NEED_LOGIN', 'PLATFORM_BLOCKED'].includes(error.code)) blocked = error
          if (error.code === 'RATE_LIMITED') { retryAfter = Date.now() + 3_600_000; await save() }
        }
        throw error
      }
    })
    queue = operation.catch(() => undefined)
    return operation
  }
  async function startGateway() {
    await (gatewayStarting ??= (async () => {
      if (gatewayUrl) return
      // The SDK and research adapter share the same queue, so two conversations cannot
      // type into the same account at once. The second MCP remains an HTTP server.
      const server = createHttpServer(async (incoming, outgoing) => {
        if (incoming.url !== '/mcp' || incoming.headers.authorization !== 'Bearer ' + token) { outgoing.writeHead(403).end(); return }
        if (incoming.method !== 'POST') { outgoing.writeHead(405).end(); return }
        const controller = new AbortController()
        outgoing.once('close', () => { if (!outgoing.writableEnded) controller.abort() })
        let id: unknown = null
        try {
          let body = ''
          for await (const chunk of incoming) { body += chunk; if (body.length > 1024 * 1024) throw new Error('body too large') }
          const message = JSON.parse(body)
          id = message.id
          if (!enabled || disposed) throw new Error('disconnected')
          if (id === undefined) { outgoing.writeHead(202).end(); return }
          let result: unknown
          if (message.method === 'tools/call') {
            const name = message.params?.name
            if (!XHS_AGENT_TOOLS.includes(name) || message.params?.arguments?.products !== undefined) throw new Error('tool not enabled')
            const args = { ...message.params?.arguments }
            // research exposes an opaque citation, not the signed access token.
            // Let reply tools consume that same citation without a second search.
            const target = references.get(args.xsec_token)
            if (target) {
              const url = new URL(target), noteId = url.pathname.split('/').filter(Boolean).at(-1)!
              if (args.feed_id !== noteId && args.feed_id !== args.xsec_token) throw new Error('citation mismatch')
              args.feed_id = noteId; args.xsec_token = url.searchParams.get('xsec_token')
            }
            result = await call(name, args, controller.signal)
          } else {
            if (!['initialize', 'tools/list', 'ping'].includes(message.method)) throw new Error('unsupported method')
            result = await rpc(message.method, message.params ?? {}, controller.signal)
            if (message.method === 'tools/list') {
              const data = result as { tools: { name: string }[] }
              result = { ...data, tools: data.tools.filter((tool) => XHS_AGENT_TOOLS.includes(tool.name)).map((tool) => {
                const copy = structuredClone(tool) as typeof tool & { inputSchema?: { properties?: Record<string, { description?: string }> } }
                const access = copy.inputSchema?.properties?.xsec_token
                if (access) access.description = '优先使用 research 返回的笔记 refId；feed_id 可填写同一个 refId。也接受小红书工具返回的访问参数。不得在用户回复中输出访问参数。'
                return copy
              }) }
            }
          }
          outgoing.setHeader('Content-Type', 'application/json')
          outgoing.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
        } catch (error) {
          if (!outgoing.destroyed) {
            outgoing.setHeader('Content-Type', 'application/json')
            outgoing.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: error instanceof ResearchError ? error.message : '小红书连接已断开，或此操作未开放。请检查渠道连接。' }] } }))
          }
        }
      })
      gateway = server
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      gatewayUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port
    })().finally(() => { gatewayStarting = undefined }))
  }
  async function connect(signal?: AbortSignal) {
    await load()
    phase('starting', '正在启动小红书 MCP 服务…')
    await start(true, signal)
    enabled = true
    await save()
    phase('idle', '小红书 MCP 已连接，登录状态待检查。')
  }
  async function login() {
    if (connectionController) throw new ResearchError('BUSY', '正在连接小红书，请稍候或取消连接。')
    const controller = connectionController = new AbortController()
    try {
      await connect(controller.signal)
      phase('starting_browser', '服务已连接，正在启动专用浏览器获取二维码…')
      const result = await call('get_login_qrcode', {}, controller.signal)
      const image = result.content?.find((block) => block.type === 'image' && block.mimeType === 'image/png')
      loginQrCode = image?.data ? 'data:image/png;base64,' + image.data : undefined
      loginQrExpiresAt = loginQrCode ? new Date(Date.now() + 4 * 60_000).toISOString() : undefined
      phase(loginQrCode ? 'waiting_scan' : 'idle', loginQrCode ? '请使用小红书 App 扫码，再点击“检查登录状态”。二维码失效后可重新获取。' : '请检查登录状态，确认当前小红书账号。')
    } catch (error) {
      const failure = controller.signal.aborted ? new ResearchError('CANCELLED', '已取消小红书连接，可以重新连接。') : error
      phase(controller.signal.aborted ? 'cancelled' : 'failed', failure instanceof ResearchError ? failure.message : '小红书连接失败，请重新连接。')
      throw failure
    } finally { connectionController = undefined }
  }
  async function check() {
    await load()
    if (!enabled) throw new ResearchError('NEED_SETUP', '请先连接小红书 MCP。')
    const result = await call('check_login_status')
    const text = result.content?.map((block) => block.text ?? '').join('\n') ?? ''
    const ready = /✅\s*已登录/.test(text)
    const missing = /❌\s*未登录/.test(text)
    if (ready) { loginQrCode = undefined; loginQrExpiresAt = undefined; blocked = undefined; connectionPhase = 'idle' }
    lastMessage = ready ? '已确认小红书登录，可以调研、发布笔记和回复评论。' : missing ? '小红书尚未登录，请本人扫码后重新检查。' : '暂时无法确认小红书登录状态，请检查专用浏览器后重试。'
    return ready ? 'ready' as const : missing ? 'needs_login' as const : 'unknown' as const
  }
  async function status() {
    await load()
    if (loginQrExpiresAt && Date.parse(loginQrExpiresAt) <= Date.now()) { loginQrCode = undefined; loginQrExpiresAt = undefined }
    return { enabled, connected: !!endpoint, message: lastMessage, connectionPhase, loginQrCode, loginQrExpiresAt, retryAfter: retryAfter > Date.now() ? new Date(retryAfter).toISOString() : undefined }
  }
  async function agentConfig() {
    await load()
    if (!enabled) return undefined
    try { await start(); await startGateway(); return config() } catch { return undefined }
  }
  return { call, rpc, connect, login, check, status, agentConfig,
    cancelConnection: async () => { connectionController?.abort(); await stop(); phase('cancelled', '已取消小红书连接，可以重新连接。') },
    rememberReference: (refId: string, url: string) => { while (references.size >= 300) references.delete(references.keys().next().value!); references.set(refId, url) },
    clearReferences: () => references.clear(),
    disconnect: async () => { enabled = false; references.clear(); loginQrCode = undefined; loginQrExpiresAt = undefined; await save(); await stop() },
    dispose: async () => {
      disposed = true
      await gatewayStarting?.catch(() => undefined)
      gateway?.closeAllConnections()
      if (gateway) await new Promise<void>((resolve) => gateway!.close(() => resolve()))
      gateway = undefined; gatewayUrl = undefined
      await stop(); await starting?.catch(() => undefined); await stop()
    },
  }
}
export type XhsRuntime = ReturnType<typeof createXhsRuntime>
