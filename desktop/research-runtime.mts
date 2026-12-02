import { execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { sourceLabels, type ResearchCode, type ResearchSource } from './research-contract.js'

export class ResearchError extends Error {
  constructor(public code: ResearchCode, message: string, public userAction?: string) { super(message); this.name = 'ResearchError' }
}
export type CliRun = (args: string[], options?: { profileId?: string; signal?: AbortSignal; timeout?: number; source?: ResearchSource }) => Promise<unknown>

export function parseCliOutput(stdout: string): unknown {
  const text = stdout.replace(/^\uFEFF/, '').trim()
  try { return JSON.parse(text) } catch { /* Some Node versions print warnings before the single JSON envelope. */ }
  for (const line of text.split(/\r?\n/).reverse()) {
    try { const value = JSON.parse(line); if (value && typeof value === 'object' && 'ok' in value) return value } catch { /* Not an envelope. */ }
  }
  throw new ResearchError('UPSTREAM_BROKEN', '调研返回的数据无法解析，请稍后重试。')
}
export function cliError(value: unknown, source?: ResearchSource): ResearchError {
  const label = source ? sourceLabels[source] : '调研'
  const envelope = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const error = envelope.error && typeof envelope.error === 'object' ? envelope.error as Record<string, unknown> : envelope
  const code = String(error.code ?? '').toUpperCase()
  const detail = String(error.message ?? '')
  if (source === 'bilibili') {
    if (/-509/.test(detail)) return new ResearchError('RATE_LIMITED', 'B站请求受到限流，请稍后再试。')
    if (/风控|captcha|risk|验证|(?:^|[^0-9])-352(?:[^0-9]|$)|(?:^|[^0-9])412(?:[^0-9]|$)/i.test(detail)) return new ResearchError('PLATFORM_BLOCKED', 'B站要求安全验证。', '请在调研渠道打开B站，由本人处理验证后重试。')
    if (/EMPTY_RESULT/.test(code)) return new ResearchError('NOT_FOUND', 'B站未返回该项资料；字幕可能未提供，评论可能为空。')
    // Upstream merges permission errors with login. A bare -403 is ambiguous.
    if (/-403/.test(detail) && !/未登录|请登录|not logged|hidden behind login/i.test(detail)) return new ResearchError('UPSTREAM_BROKEN', 'B站拒绝了资料访问，原因未能确认；不能据此判断需要登录。')
    if (/-101/.test(detail)) return new ResearchError('NEED_LOGIN', 'B站需要登录。', '请在调研渠道打开B站，由本人完成登录。')
    if (/-404/.test(detail)) return new ResearchError('NOT_FOUND', 'B站视频不存在或已不可访问。')
  }
  // Only classify upstream signals; never put raw upstream output (possibly credentials) in history.
  if (/RATE_LIMIT|TOO_MANY/.test(code) || /429|PC频控页|频控页|请求太频繁|访问频次|too many requests/i.test(detail)) return new ResearchError('RATE_LIMITED', label + '请求受到限流，已暂停该渠道，请稍后再试。')
  if (/SECURITY|CAPTCHA|ACCOUNT_RISK/.test(code) || /验证码|安全验证|安全限制|环境异常|captcha|验证中心|verify\.meituan/i.test(detail)) return new ResearchError('PLATFORM_BLOCKED', label + '要求安全验证。', '请在调研渠道中打开' + label + '，由本人完成验证后重试。')
  if (/AUTH_REQUIRED|LOGIN_REQUIRED|AUTH_EXPIRED/.test(code) || /请登录|登录后查看|requires login|logged.out|sign in/i.test(detail)) return new ResearchError('NEED_LOGIN', label + '登录状态不可用。', '请在调研渠道中打开' + label + '，由本人登录后重试。')
  if (/BROWSER_CONNECT|EXTENSION|PROFILE|DAEMON|ECONNREFUSED/.test(code) || /extension.*connect|profile.*connect|Browser Bridge|daemon/i.test(detail)) return new ResearchError('NEED_SETUP', '浏览器连接不可用。', '请打开专用浏览器，确认 OpenCLI 扩展已启用，然后刷新连接。')
  if (/BUSY|SESSION_BUSY/.test(code)) return new ResearchError('BUSY', label + '浏览器正忙，请等待当前操作结束。')
  if (/TIMEOUT|TIMED_OUT/.test(code)) return new ResearchError('TIMEOUT', label + '查询超时，已停止等待。')
  if (code === 'COUNTS_NOT_LOADED') return new ResearchError('UPSTREAM_BROKEN', '笔记互动信息未能加载。', '请保持调研浏览器窗口可见，再重新读取。')
  if (/NOT_FOUND/.test(code)) return new ResearchError('NOT_FOUND', label + '资料已找不到。')
  if (/ARGUMENT|USAGE|BAD_INPUT/.test(code)) return new ResearchError('BAD_INPUT', label + '查询参数无效，请检查链接或重新搜索。')
  return new ResearchError('UPSTREAM_BROKEN', label + '暂未返回可验证的数据。请稍后重试，不要将此错误当作没有搜索结果。')
}
export function unwrapCli(value: unknown, source?: ResearchSource): unknown {
  if (value && typeof value === 'object' && 'ok' in value) {
    const envelope = value as { ok: boolean; data?: unknown }
    if (!envelope.ok) throw cliError(value, source)
    return envelope.data
  }
  throw new ResearchError('UPSTREAM_BROKEN', '没有收到有效的浏览器执行结果。')
}

/** Explicit settings action only. Ordinary setup/status/query calls never stop a shared daemon. */
export async function updateOpenCliService(run: CliRun, prepare: () => Promise<void>) {
  const state = await run(['daemon', 'status'], { timeout: 5000 }) as { running?: boolean; stale?: boolean; pending?: number; commandResultUnknown?: number }
  if (state.running && state.stale) {
    if ((state.pending ?? 0) > 0 || (state.commandResultUnknown ?? 0) > 0) {
      throw new ResearchError('BUSY', '连接服务仍有查询正在执行，请等其他 OpenCLI 任务结束后再更新。')
    }
    const stopped = await run(['daemon', 'stop'], { timeout: 8000 }) as { running?: boolean }
    if (stopped.running !== false) throw new ResearchError('NEED_SETUP', '旧版连接服务未能停止，请稍后重试。')
    let exited = false
    for (let attempt = 0; attempt < 12; attempt++) {
      const current = await run(['daemon', 'status'], { timeout: 3000 }) as { running?: boolean; stale?: boolean }
      if (!current.running || !current.stale) { exited = true; break }
      await delay(250)
    }
    if (!exited) throw new ResearchError('NEED_SETUP', '旧版连接服务仍在退出，请稍后再次更新。')
  }
  await prepare()
}

export function createOpenCliRuntime(profile: string) {
  const require = createRequire(import.meta.url)
  function cliPath() {
    try { return require.resolve('@jackwener/opencli') }
    catch { throw new ResearchError('NEED_SETUP', '调研运行依赖未安装完整，请重新安装店知或运行 npm ci。') }
  }
  const directory = join(profile, 'research')
  const environment = (): NodeJS.ProcessEnv => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: join(directory, 'runtime-home'), USERPROFILE: join(directory, 'runtime-home'),
      OPENCLI_CONFIG_DIR: join(directory, 'opencli'), OPENCLI_CACHE_DIR: join(directory, 'cache'), OPENCLI_WINDOW: 'background' }
    for (const key of Object.keys(env)) if (/ANTHROPIC|OPENAI|AUTH_TOKEN|API_KEY|COOKIE|OPENCLI_PROFILE|OPENCLI_CDP|OPENCLI_DAEMON_PORT/i.test(key)) delete (env as NodeJS.ProcessEnv)[key]
    return env
  }
  const run: CliRun = async (args, options = {}) => {
    await mkdir(directory, { recursive: true })
    options.signal?.throwIfAborted()
    const env = environment()
    if (options.profileId) env.OPENCLI_PROFILE = options.profileId
    env.OPENCLI_BROWSER_COMMAND_TIMEOUT = String(Math.max(5, Math.floor(((options.timeout ?? 60_000) - 5000) / 1000)))
    // Namespace commands emit JSON intrinsically and reject -f; site adapters accept it.
    const command = ['xiaohongshu', 'jd', 'taobao', 'bilibili'].includes(args[0]) ? [...args, '-f', 'json'] : args
    const stdout = await new Promise<string>((resolve, reject) => {
      cliPath()
      execFile(process.execPath, [fileURLToPath(new URL('./research-cli.mjs', import.meta.url)), ...command], {
        cwd: directory, env, windowsHide: true, timeout: options.timeout ?? 60_000, maxBuffer: 2 * 1024 * 1024, signal: options.signal,
      }, (error, stdout) => {
        if (options.signal?.aborted) { reject(new ResearchError('CANCELLED', '调研已停止。')); return }
        if (error && 'killed' in error && error.killed) { reject(new ResearchError('TIMEOUT', '浏览器查询超时，已停止等待。')); return }
        if (stdout.trim()) { resolve(stdout); return }
        reject(new ResearchError('UPSTREAM_BROKEN', '浏览器执行未返回数据，请检查连接。'))
      })
    })
    return unwrapCli(parseCliOutput(stdout), options.source ?? (args[0] === 'xiaohongshu' ? 'xiaohongshu' : undefined))
  }
  async function prepare() {
    const state = await run(['daemon', 'status'], { timeout: 5000 }) as { running?: boolean; stale?: boolean }
    if (state.stale) throw new ResearchError('NEED_SETUP', '浏览器连接服务需要更新。', '请先结束其他 OpenCLI 任务，再在调研渠道中点击“更新连接服务”。')
    if (state.running) return
    // Start the bundled daemon only when absent. Never restart or stop another application's daemon.
    const child = spawn(process.execPath, [join(dirname(cliPath()), 'daemon.js')], { env: environment(), stdio: 'ignore', windowsHide: true })
    let failed = false
    child.once('error', () => { failed = true })
    child.unref()
    for (let attempt = 0; attempt < 8; attempt++) {
      await delay(250)
      if (failed) break
      const status = await run(['daemon', 'status'], { timeout: 2500 }) as { running?: boolean }
      if (status.running) return
    }
    throw new ResearchError('NEED_SETUP', '浏览器桥接服务未能启动，请检查本机端口和运行环境。')
  }
  return { run, prepare }
}
