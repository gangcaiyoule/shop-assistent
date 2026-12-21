import { randomUUID } from 'node:crypto'
import { checkResearchAuth, type AuthState } from './research-auth.mjs'
import { openResearchBrowser } from './research-browser.mjs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { researchInputSchema, researchSources, sourceLabels, connectedResearchSources, researchLoginUrls, researchCommandSchema, type ConnectedResearchSource, type ResearchInput, type ResearchSource, type ResearchResult, type ResearchSourceResult, type ResearchItem, type ResearchStatus, type ResearchChannel, type ResearchProfile, type ResearchCommandInput } from './research-contract.js'
import { createOpenCliRuntime, updateOpenCliService, ResearchError, type CliRun } from './research-runtime.mjs'
import { bilibiliVideoUrl, researchBilibili } from './research-bilibili.mjs'
import { jdProductUrl, researchJd } from './research-jd.mjs'
import { isPlaywrightSource, researchBackends } from './research-sources.js'
import { createResearchPlaywright, SUNING_PROFILE_ID, XIANYU_PROFILE_ID, type ResearchBrowserRuntime } from './research-playwright.mjs'
import { suningProductUrl, researchSuning, type SuningDecide } from './research-suning.mjs'

import { xianyuProductUrl, researchXianyu, type XianyuDecide } from './research-xianyu.mjs'
import { createXhsRuntime, XHS_PROFILE, type XhsRuntime } from './xiaohongshu-runtime.mjs'
import { createXhsSessionPool, defaultXhsSessionFactory, type XhsSessionPool } from './xiaohongshu-session-pool.mjs'
import { researchXiaohongshu } from './research-xiaohongshu.mjs'

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const valueText = (value: unknown, limit = 1000) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, limit) : ''
const sourceError = (error: unknown, source: ResearchSource): ResearchError => error instanceof ResearchError ? error : new ResearchError('UPSTREAM_BROKEN', sourceLabels[source] + '查询失败，请检查连接后重试。')

export function noteUrl(target: string): string {
  let url: URL
  try { url = new URL(target) } catch { throw new ResearchError('BAD_INPUT', '请使用搜索返回的笔记引用，或完整小红书笔记链接。') }
  if (url.protocol !== 'https:' || !['www.xiaohongshu.com', 'xiaohongshu.com'].includes(url.hostname) || url.port || url.username || url.password || !/^\/(?:explore|search_result)\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) || !url.searchParams.get('xsec_token')) {
    throw new ResearchError('BAD_INPUT', '请先搜索，再用结果的 refId 读取；直接链接需要包含 xsec_token。')
  }
  // Allow only the content access parameters, never pass unrelated URL credentials onward.
  const safe = new URL(url.origin + url.pathname)
  safe.searchParams.set('xsec_token', url.searchParams.get('xsec_token')!)
  if (url.searchParams.get('xsec_source')) safe.searchParams.set('xsec_source', url.searchParams.get('xsec_source')!)
  return safe.href
}
export function publicNoteUrl(url: string): string {
  const parsed = new URL(url)
  return 'https://www.xiaohongshu.com/explore/' + parsed.pathname.split('/').filter(Boolean).at(-1)
}
export function normalizeResearchInput(input: ResearchInput): ResearchInput {
  const sources = input.sources ?? []
  if (sources.length === 1 && sources[0] === 'xiaohongshu' && ['search', 'read', 'comments'].includes(input.action) && input.kind === undefined) {
    return { ...input, kind: 'note' }
  }
  return input
}

function channelInputError(source: ResearchSource, input: ResearchInput): ResearchError | undefined {
  if (source === 'xianyu' && input.action === 'comments') {
    return new ResearchError('UNSUPPORTED', '闲鱼当前支持商品搜索和详情，尚不支持评价或留言。', '请改用 search 或 read，闲鱼暂不提供评论读取。')
  }
  const expectedKind = source === 'xiaohongshu' ? 'note' : source === 'bilibili' ? 'video' : ['jd', 'suning', 'xianyu'].includes(source) ? 'product' : undefined
  if (expectedKind && input.kind !== expectedKind) {
    return new ResearchError('UNSUPPORTED', `${sourceLabels[source]}调研需要 kind=${expectedKind}。`, `请将 kind 设置为 ${expectedKind} 后重试。`)
  }
  if (source === 'bilibili' && input.action === 'subtitle' && input.kind !== 'video') {
    return new ResearchError('BAD_INPUT', 'B站字幕需要 kind=video。', '请将 kind 设置为 video 后重试。')
  }
  return undefined
}

export function safeResearchInput(input: ResearchInput) {
  if (!input.target || !/^[a-z][a-z0-9+.-]*:/i.test(input.target)) return input
  try {
    const url = new URL(input.target)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ...input, target: '无效资料链接' }
    url.username = ''; url.password = ''; url.search = ''; url.hash = ''
    return { ...input, target: url.href }
  } catch { return { ...input, target: '无效资料链接' } }
}

export function createResearchService(profile: string, options: { run?: CliRun; prepare?: () => Promise<void>; openBrowser?: typeof openResearchBrowser; searchInterval?: number; now?: () => number; browser?: ResearchBrowserRuntime; xianyuBrowser?: ResearchBrowserRuntime; xianyuCooldown?: () => Promise<string | undefined>; xhs?: XhsRuntime; xhsPool?: XhsSessionPool; xhsConcurrency?: number } = {}) {
  const runtime = createOpenCliRuntime(profile)
  const xhs = options.xhs ?? createXhsRuntime(profile)
  const xhsPool = options.xhsPool ?? createXhsSessionPool({
    profile, base: xhs, maxSessions: options.xhsConcurrency ?? (options.xhs ? 1 : 2),
    includeBase: !!options.xhs, createSession: options.xhs ? undefined : defaultXhsSessionFactory(profile),
  })
  const browser = options.browser ?? createResearchPlaywright(profile)
  const xianyuBrowser = options.xianyuBrowser ?? createResearchPlaywright(profile, { source: 'xianyu' })
  const browserFor = (source: ConnectedResearchSource) => source === 'xianyu' ? xianyuBrowser : browser
  const run = options.run ?? runtime.run
  const now = options.now ?? Date.now
  const statePath = join(profile, 'research', 'connection.json')
  const refs = new Map<string, { url: string; profileId: string; source: ConnectedResearchSource; kind: 'note' | 'product' | 'video'; sessionId?: string }>()
  let loaded = false
  let loading: Promise<void> | undefined
  let managing = false
  let queue: Promise<void> = Promise.resolve()
  const queues = new Map<string, Promise<void>>()
  let pending = 0
  const nextXhsSearch = new Map<string, number>()
  let nextJdRequest = 0
  let nextSuningRequest = 0
  let nextXianyuRequest = 0
  let nextBilibiliRequest = 0
  const channelStates = Object.fromEntries(connectedResearchSources.map((source) => [source, {
    source, label: sourceLabels[source], implemented: true, actions: source === 'xianyu' ? ['search', 'read'] : source === 'bilibili' ? ['search', 'read', 'comments', 'subtitle'] : ['search', 'read', 'comments'],
    kinds: [source === 'xiaohongshu' ? 'note' : source === 'bilibili' ? 'video' : 'product'], backend: researchBackends[source], state: 'not_configured', message: '请先连接浏览器并登录' + sourceLabels[source] + '。',
  }])) as Record<ConnectedResearchSource, ResearchChannel>

  async function load() {
    if (loaded) return
    await (loading ??= (async () => {
      try {
        const saved = JSON.parse(await readFile(statePath, 'utf8'))
        const legacy = saved.version === 1 || saved.version === undefined
        const entries: Record<string, unknown> = legacy ? { xiaohongshu: saved } : saved.version === 2 ? record(saved.channels) : {}
        for (const source of connectedResearchSources) {
          const entry = record(entries[source])
          const channel = channelStates[source]
          if (typeof entry.profileId === 'string' && entry.profileId.length > 0 && entry.profileId.length <= 200) channel.profileId = entry.profileId
          if (source === 'xiaohongshu') channel.profileId = undefined // OpenCLI bindings cannot authenticate the new MCP session.
          if (typeof entry.lastSuccessAt === 'string' && Number.isFinite(Date.parse(entry.lastSuccessAt))) channel.lastSuccessAt = entry.lastSuccessAt
          if (typeof entry.retryAfter === 'string' && Date.parse(entry.retryAfter) > now()) channel.retryAfter = entry.retryAfter
          if (channel.profileId) {
            channel.state = channel.retryAfter ? 'rate_limited' : 'unknown'
            channel.message = channel.retryAfter ? sourceLabels[source] + '仍在限流冷却期，请稍后再试。' : '已保存浏览器连接，登录状态将在实际查询时确认。'
          }
        }
        if (legacy) await saveBinding()
      } catch { /* First launch or a damaged local binding does not block other tools. */ }
      loaded = true
    })())
  }
  function channels(): ResearchChannel[] {
    return researchSources.map((source) => source in channelStates ? { ...channelStates[source as ConnectedResearchSource] } : { source, label: sourceLabels[source], implemented: false, actions: [], state: 'unavailable', message: '此渠道尚未实现，不影响其他渠道使用。' })
  }
  async function profiles(): Promise<{ daemonRunning: boolean; daemonStale: boolean; profiles: ResearchProfile[] }> {
    const data = record(await run(['profile', 'list'], { timeout: 5000 }))
    if (typeof data.daemonRunning !== 'boolean' || !Array.isArray(data.profiles)) throw new ResearchError('UPSTREAM_BROKEN', '浏览器连接数据格式异常，请检查调研运行依赖。')
    return { daemonRunning: data.daemonRunning === true, daemonStale: data.daemonStale === true, profiles: (Array.isArray(data.profiles) ? data.profiles : []).flatMap((entry, index) => {
      const item = record(entry)
      return typeof item.contextId === 'string' ? [{ id: item.contextId, label: valueText(item.alias, 80) || '浏览器连接 ' + (index + 1), connected: item.connected === true && data.daemonStale !== true }] : []
    }) }
  }
  async function status(): Promise<ResearchStatus> {
    await load()
    // A missing/stale OpenCLI must never make the Playwright channel disappear.
    let connection: Awaited<ReturnType<typeof profiles>> & { connectionMessage?: string }
    try { connection = await profiles() }
    catch { connection = { daemonRunning: false, daemonStale: false, profiles: [], connectionMessage: 'OpenCLI 浏览器连接暂不可用，苏宁和闲鱼使用独立连接。' } }
    for (const source of connectedResearchSources) {
      const channel = channelStates[source]
      if (source === 'xiaohongshu') {
        const state = await xhs.status()
        channel.profileId = state.enabled ? XHS_PROFILE : undefined
        channel.browserConnected = state.connected
        channel.loginQrCode = state.loginQrCode
        channel.loginQrExpiresAt = state.loginQrExpiresAt
        channel.connectionPhase = state.connectionPhase
        if (state.connectionPhase && state.connectionPhase !== 'idle') channel.message = state.message
        if (state.retryAfter) channel.retryAfter = state.retryAfter
        if (!state.enabled) Object.assign(channel, { state: 'not_configured', message: state.message })
        else if (channel.retryAfter && Date.parse(channel.retryAfter) > now()) Object.assign(channel, { state: 'rate_limited', message: '小红书仍在限流冷却期，请稍后再试。' })
        else if (channel.state === 'not_configured' || (!state.connected && channel.state === 'ready')) Object.assign(channel, { state: 'unknown', message: state.message })
        continue
      } else if (isPlaywrightSource(source)) {
        channel.browserConnected = browserFor(source).connected()
        if (!channel.profileId) Object.assign(channel, { state: 'not_configured', message: '打开' + sourceLabels[source] + '专用浏览器，由本人登录；会话保存在本机。' })
        else if (!browserFor(source).connected() && !['needs_login', 'verification_required', 'rate_limited'].includes(channel.state)) Object.assign(channel, { state: 'unknown', message: '已保存' + sourceLabels[source] + '连接；查询时会重开专用浏览器并确认会话。' })
      } else if (connection.daemonStale) {
        channel.browserConnected = false
        Object.assign(channel, { state: 'not_configured', message: '浏览器连接服务需要更新。安装扩展和打开浏览器仍可继续，连接前请点击“更新连接服务”。' })
      } else if (!channel.profileId) {
        channel.browserConnected = false
        Object.assign(channel, { state: 'not_configured', message: '请先选择并连接浏览器，再由本人登录' + sourceLabels[source] + '。' })
      } else if (!connection.profiles.some((entry) => entry.id === channel.profileId && entry.connected)) {
        channel.browserConnected = false
        Object.assign(channel, { state: 'not_configured', message: '所选浏览器未连接，请打开专用浏览器并刷新。' })
      } else {
        channel.browserConnected = true
        if (channel.state === 'not_configured') Object.assign(channel, { state: channel.retryAfter && Date.parse(channel.retryAfter) > now() ? 'rate_limited' : 'unknown', message: '浏览器已连接，登录状态可通过检查确认。' })
      }
    }
    return { ...connection, channels: channels() }
  }
  async function saveBinding() {
    await mkdir(join(profile, 'research'), { recursive: true })
    const temp = statePath + '.tmp'
    await writeFile(temp, JSON.stringify({ version: 2, channels: Object.fromEntries(connectedResearchSources.map((source) => [source, {
      profileId: channelStates[source].profileId, retryAfter: channelStates[source].retryAfter, lastSuccessAt: channelStates[source].lastSuccessAt,
    }])) }), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, statePath)
  }
  async function requireConnection(source: ConnectedResearchSource) {
    if (source === 'xiaohongshu') {
      if (!(await xhs.status()).enabled) throw new ResearchError('NEED_SETUP', '请先连接小红书 MCP 并扫码登录。')
      return
    }
    const binding = channelStates[source].profileId
    if (!binding) throw new ResearchError('NEED_SETUP', '请先选择并连接浏览器。')
    if (isPlaywrightSource(source)) return
    const current = await profiles()
    if (current.daemonStale) throw new ResearchError('NEED_SETUP', '浏览器连接服务需要更新，请先结束其他 OpenCLI 任务，再在调研渠道中点击“更新连接服务”。')
    if (!current.profiles.some((entry) => entry.id === binding && entry.connected)) throw new ResearchError('NEED_SETUP', '所选浏览器已断开，请打开专用浏览器并刷新连接。')
  }
  async function command(value: ResearchCommandInput): Promise<ResearchStatus> {
    const command = researchCommandSchema.parse(value)
    await load()
    if (command.method === 'status') return status()
    if (command.method === 'cancelConnection') {
      await xhs.cancelConnection()
      return status()
    }
    if (managing && pending === 0) throw new ResearchError('BUSY', '正在更改浏览器连接，请稍后检查。')
    let release: (() => void) | undefined
    if (command.method === 'check' || command.method === 'login') {
      const previous = queue
      const gate = new Promise<void>((resolve) => { release = resolve })
      queue = previous.then(() => gate)
      pending++
      await previous
    } else if (pending || managing) throw new ResearchError('BUSY', '正在调研或更新连接，请等待完成后再更改连接。')
    managing = true
    try {
      if (command.method === 'check') {
        const channel = channelStates[command.source]
        const binding = channel.profileId
        if (channel.retryAfter && Date.parse(channel.retryAfter) > now()) return await status()
        await requireConnection(command.source)
        let state: AuthState
        try { state = command.source === 'xiaohongshu' ? await xhs.check() : await checkResearchAuth(command.source, { run, profileId: binding!, ...(isPlaywrightSource(command.source) ? { browser: browserFor(command.source) } : {}) }) }
        catch { state = 'unknown' }
        if (channel.profileId !== binding) throw new ResearchError('NEED_SETUP', '浏览器连接已变更，请重新检查。')
        const messages: Record<AuthState, string> = {
          ready: '已确认登录，可继续查询；具体资料能否读取以查询结果为准。',
          needs_login: '尚未登录，请在当前绑定的浏览器中完成登录。',
          verification_required: '平台仍要求安全验证，请在当前浏览器中完成。',
          rate_limited: '平台暂时限制访问，请稍后再试。',
          unknown: '暂时无法确认登录状态，可以检查浏览器后重试，或尝试查询。',
        }
        Object.assign(channel, { state, message: messages[state], loginCheckedAt: new Date(now()).toISOString() })
        if (state === 'rate_limited') { channel.retryAfter = new Date(now() + 60 * 60_000).toISOString(); await saveBinding() }
      } else if (command.method === 'prepare') {
        if (command.source === 'xiaohongshu') { await xhs.connect(); return await status() }
        if (isPlaywrightSource(command.source)) return await status()
        // Refresh reports a stale service as a recoverable status, not an IPC error.
        if (!(await profiles()).daemonStale) await (options.prepare ?? runtime.prepare)()
      } else if (command.method === 'updateService') {
        await updateOpenCliService(run, options.prepare ?? runtime.prepare)
      } else if (command.method === 'bind') {
        if (command.source === 'xiaohongshu') throw new ResearchError('BAD_INPUT', '小红书使用独立 MCP，请直接连接并扫码登录。')
        if (isPlaywrightSource(command.source)) throw new ResearchError('BAD_INPUT', sourceLabels[command.source] + '不需要选择 OpenCLI 浏览器，请直接打开专用浏览器登录。')
        const channel = channelStates[command.source]
        const current = await profiles()
        if (!current.profiles.some((entry) => entry.id === command.profileId && entry.connected)) throw new ResearchError('NEED_SETUP', '这个浏览器连接已不可用，请刷新列表。')
        clearRefs(command.source)
        Object.assign(channel, { profileId: command.profileId, state: channel.retryAfter && Date.parse(channel.retryAfter) > now() ? 'rate_limited' : 'unknown', message: '浏览器已连接。请本人登录' + channel.label + '，再开始搜索。', lastSuccessAt: undefined })
        await saveBinding()
      } else if (command.method === 'disconnect') {
        const channel = channelStates[command.source]
        clearRefs(command.source)
        Object.assign(channel, { profileId: undefined, state: 'not_configured', message: '已断开' + channel.label + '渠道，浏览器登录资料仍保留。', lastSuccessAt: undefined })
        if (isPlaywrightSource(command.source)) await browserFor(command.source).disconnect()
        if (command.source === 'xiaohongshu') await xhsPool.disconnect()
        await saveBinding()
      } else if (command.method === 'login') {
        const channel = channelStates[command.source]
        if (command.source === 'xiaohongshu') {
          await xhs.login()
          channel.profileId = XHS_PROFILE
          Object.assign(channel, { state: 'unknown', message: (await xhs.status()).message })
          await saveBinding()
          return await status()
        } else if (isPlaywrightSource(command.source)) {
          await browserFor(command.source).openLogin()
          channel.profileId = command.source === 'xianyu' ? XIANYU_PROFILE_ID : SUNING_PROFILE_ID
          await saveBinding()
        } else {
          const connection = await profiles().catch(() => undefined)
          const online = !connection?.daemonStale && connection?.profiles.some((entry) => entry.id === channel.profileId && entry.connected)
          if (!channel.profileId || !online) {
            // Opening a recovery browser cannot require the broken bridge it repairs.
            // Keep the old binding: a different extension profile requires explicit selection.
            await (options.openBrowser ?? openResearchBrowser)(profile, 'login', command.source)
            const current = await status()
            const opened = current.channels.find((entry) => entry.source === command.source)!
            opened.message = connection?.daemonStale ? '已打开专用浏览器。连接服务需要更新，请在连接设置中更新后刷新。'
              : '已打开专用浏览器。请确认扩展已启用，再刷新浏览器连接；若原连接未恢复，在管理连接中选择并连接当前浏览器。'
            return current
          }
          await requireConnection(command.source)
          // Opens a page only on an explicit UI action; it does not type credentials or wait for login.
          await run(['browser', '--session', 'shop-research-login-' + command.source, '--window', 'foreground', 'open', researchLoginUrls[command.source]], { profileId: channel.profileId, source: command.source, timeout: 20_000 })
        }
        Object.assign(channel, { state: channel.retryAfter && Date.parse(channel.retryAfter) > now() ? 'rate_limited' : 'unknown', message: '请在浏览器中本人完成登录或验证，然后回到店知查询。' })
      } else if (command.method === 'openReference') {
        const saved = refs.get(command.refId)
        if (!saved || saved.profileId !== channelStates[saved.source].profileId) throw new ResearchError('NOT_FOUND', '此来源引用已过期，请重新搜索后打开。')
        await requireConnection(saved.source)
        if (saved.source === 'xiaohongshu') {
          // Open the public source in the user's default browser; keep the signed access parameter local.
          return { ...await status(), referenceUrl: publicNoteUrl(saved.url) }
        } else if (isPlaywrightSource(saved.source)) await browserFor(saved.source).openLogin(saved.source === 'xianyu' ? xianyuProductUrl(saved.url) : suningProductUrl(saved.url))
        else await run(['browser', '--session', 'shop-research-evidence-' + saved.source, '--window', 'foreground', 'open', saved.url], { profileId: saved.profileId, source: saved.source, timeout: 20_000 })
      }
      return await status()
    } finally { managing = false; if (release) { pending--; release() } }
  }
  function failState(source: ConnectedResearchSource, error: ResearchError) {
    const channel = channelStates[source]
    Object.assign(channel, { checkedAt: new Date(now()).toISOString(), message: error.message,
      state: error.code === 'NEED_LOGIN' ? 'needs_login' : error.code === 'PLATFORM_BLOCKED' ? 'verification_required' : error.code === 'RATE_LIMITED' ? 'rate_limited' : error.code === 'NEED_SETUP' ? 'not_configured' : error.code === 'CANCELLED' || error.code === 'BAD_INPUT' || error.code === 'NOT_FOUND' ? channel.state : 'unavailable' })
    if (error.code === 'RATE_LIMITED' && (!channel.retryAfter || Date.parse(channel.retryAfter) <= now())) {
      channel.retryAfter = new Date(now() + 60 * 60_000).toISOString()
    }
  }
  function clearRefs(source: ConnectedResearchSource) {
    for (const [id, saved] of refs) if (saved.source === source) refs.delete(id)
    if (source === 'xiaohongshu') void xhsPool.clearReferences()
  }
  function ref(source: ConnectedResearchSource, url: string, kind: 'note' | 'product' | 'video', sessionId?: string) {
    const refId = randomUUID()
    while (refs.size >= 300) refs.delete(refs.keys().next().value!)
    refs.set(refId, { url, profileId: channelStates[source].profileId!, source, kind, ...(sessionId ? { sessionId } : {}) })
    if (source === 'xiaohongshu') xhs.rememberReference(refId, url)
    return refId
  }
  function resolveXhsTarget(kind: 'note', target?: string) {
    if (!target) throw new ResearchError('BAD_INPUT', '读取资料或评论需要来源链接或搜索结果的 refId。')
    const saved = refs.get(target)
    if (saved) {
      if (saved.source !== 'xiaohongshu' || saved.kind !== kind) throw new ResearchError('BAD_INPUT', '来源引用的渠道或内容类型不匹配，请使用对应渠道的搜索结果。')
      if (saved.profileId !== channelStates.xiaohongshu.profileId) throw new ResearchError('NOT_FOUND', '浏览器连接已改变，请重新搜索。')
      return { url: saved.url, sessionId: saved.sessionId }
    }
    return { url: noteUrl(target) }
  }
  function resolveTarget(source: ConnectedResearchSource, kind: 'note' | 'product' | 'video', target?: string) {
    if (!target) throw new ResearchError('BAD_INPUT', '读取资料或评论需要来源链接或搜索结果的 refId。')
    const saved = refs.get(target)
    if (saved) {
      if (saved.source !== source || saved.kind !== kind) throw new ResearchError('BAD_INPUT', '来源引用的渠道或内容类型不匹配，请使用对应渠道的搜索结果。')
      if (saved.profileId !== channelStates[source].profileId) throw new ResearchError('NOT_FOUND', '浏览器连接已改变，请重新搜索。')
      return saved.url
    }
    if (source === 'bilibili') {
      if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(target)) throw new ResearchError('NOT_FOUND', '来源引用已失效，请重新搜索。')
      return bilibiliVideoUrl(target)
    }
    if (!target.startsWith('https://')) throw new ResearchError('NOT_FOUND', '来源引用已失效，请重新搜索。')
    return source === 'xianyu' ? xianyuProductUrl(target) : source === 'jd' ? jdProductUrl(target) : source === 'suning' ? suningProductUrl(target) : noteUrl(target)
  }
  async function xiaohongshu(input: ResearchInput, signal: AbortSignal, onExecutionStart?: () => void): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
    const channel = channelStates.xiaohongshu
    const state = await xhs.status()
    if (!state.enabled) throw new ResearchError('NEED_SETUP', '请在小红书连接中启动 MCP 并本人扫码登录。')
    channel.profileId = XHS_PROFILE
    if (input.kind !== 'note') throw new ResearchError('UNSUPPORTED', '小红书渠道支持笔记搜索、正文和评论。')
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', '小红书仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请先在小红书专用浏览器中完成验证，再检查登录状态。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请先本人扫码登录小红书，再检查登录状态。')
    const resolved = input.action === 'search' ? { url: undefined, sessionId: undefined } : resolveXhsTarget('note', input.target)
    const lease = await xhsPool.acquire(signal, resolved.sessionId)
    try {
      const next = nextXhsSearch.get(lease.session.id) ?? 0
      await delay(Math.max(0, next - now()), undefined, { signal })
      nextXhsSearch.set(lease.session.id, now() + (options.searchInterval ?? 10_000))
      onExecutionStart?.()
      return researchXiaohongshu(input, { runtime: lease.session.runtime, signal, target: resolved.url, ref: (url) => ref('xiaohongshu', url, 'note', lease.session.id) })
    } finally {
      lease.release()
    }
  }
  async function jd(input: ResearchInput, signal: AbortSignal, onExecutionStart?: () => void): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
    if (input.kind !== 'product') throw new ResearchError('UNSUPPORTED', '京东渠道支持商品搜索、商品详情和商品评价。')
    if (input.sort !== undefined || input.publishTime !== undefined || input.withReplies !== undefined) {
      throw new ResearchError('BAD_INPUT', '京东当前不支持排序、发布日期或回复筛选，请移除这些参数后重试。')
    }
    if (input.action === 'search' && !input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
    const target = input.action === 'search' ? undefined : resolveTarget('jd', 'product', input.target)
    const channel = channelStates.jd
    const binding = channel.profileId
    if (!binding) throw new ResearchError('NEED_SETUP', '京东尚未连接浏览器。', '请在“调研渠道”中选择京东并连接浏览器。')
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', '京东仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请先在浏览器中完成京东验证，再通过京东登录入口恢复查询。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请先通过调研渠道打开京东，由本人登录后再查询。')
    await requireConnection('jd')
    // Detail/review navigation also counts toward site traffic. Space all JD
    // actions, not only searches; this is a local policy, not a rate-limit bypass.
    await delay(Math.max(0, nextJdRequest - now()), undefined, { signal })
    nextJdRequest = now() + (options.searchInterval ?? 10_000)
    onExecutionStart?.()
    return researchJd(input, { run: (args, opts) => run(args, { ...opts, source: 'jd' }), profileId: binding, signal, target, ref: (url) => ref('jd', url, 'product') })
  }
  async function suning(input: ResearchInput, signal: AbortSignal, decide?: SuningDecide, onExecutionStart?: () => void): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
    if (input.kind !== 'product') throw new ResearchError('UNSUPPORTED', '苏宁渠道支持商品搜索、详情和网页评价样本。')
    if (input.sort !== undefined || input.publishTime !== undefined || input.withReplies !== undefined) throw new ResearchError('BAD_INPUT', '苏宁当前不支持排序、发布日期或回复筛选。')
    if (input.action === 'search' && !input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
    const target = input.action === 'search' ? undefined : resolveTarget('suning', 'product', input.target)
    const channel = channelStates.suning
    await requireConnection('suning')
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', '苏宁仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请先在调研渠道打开苏宁，由本人处理验证。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请先在调研渠道打开苏宁，由本人登录后重试。')
    await delay(Math.max(0, nextSuningRequest - now()), undefined, { signal })
    nextSuningRequest = now() + (options.searchInterval ?? 10_000)
    onExecutionStart?.()
    return researchSuning(input, { browser, signal, target, decide, ref: (url) => ref('suning', url, 'product') })
  }
  async function xianyu(input: ResearchInput, signal: AbortSignal, decide?: XianyuDecide, onExecutionStart?: () => void): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
    if (input.kind !== 'product' || input.action === 'comments') throw new ResearchError('UNSUPPORTED', '闲鱼当前支持商品搜索和详情，尚不支持评价或留言。')
    if (input.sort !== undefined || input.publishTime !== undefined || input.withReplies !== undefined) throw new ResearchError('BAD_INPUT', '闲鱼当前不支持排序、日期或回复筛选。')
    if (input.action === 'search' && !input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
    const target = input.action === 'search' ? undefined : resolveTarget('xianyu', 'product', input.target)
    const channel = channelStates.xianyu
    const externalCooldown = await options.xianyuCooldown?.()
    if (externalCooldown && Date.parse(externalCooldown) > now()) {
      if (!channel.retryAfter || Date.parse(externalCooldown) > Date.parse(channel.retryAfter)) channel.retryAfter = externalCooldown
      throw new ResearchError('RATE_LIMITED', '闲鱼托管仍在限流冷却期，暂不执行闲鱼调研。')
    }
    await requireConnection('xianyu')
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', '闲鱼仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请在调研渠道打开闲鱼，由本人处理验证。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请在调研渠道打开闲鱼，由本人登录后重试。')
    await delay(Math.max(0, nextXianyuRequest - now()), undefined, { signal })
    nextXianyuRequest = now() + (options.searchInterval ?? 10_000)
    onExecutionStart?.()
    return researchXianyu(input, { browser: xianyuBrowser, signal, target, decide, ref: (url) => ref('xianyu', url, 'product') })
  }
  async function bilibili(input: ResearchInput, signal: AbortSignal, onExecutionStart?: () => void) {
    if (input.kind !== 'video') throw new ResearchError('UNSUPPORTED', 'B站支持视频搜索、详情、评论和字幕，请使用 kind=video。')
    const target = input.action === 'search' ? undefined : resolveTarget('bilibili', 'video', input.target)
    const channel = channelStates.bilibili
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', 'B站仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请在调研渠道打开B站，由本人完成验证后恢复查询。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请在调研渠道打开B站，由本人登录后恢复查询。')
    await requireConnection('bilibili')
    await delay(Math.max(0, nextBilibiliRequest - now()), undefined, { signal })
    nextBilibiliRequest = now() + (options.searchInterval ?? 10_000)
    onExecutionStart?.()
    return researchBilibili(input, { run, profileId: channel.profileId!, signal, target, ref: (url) => ref('bilibili', url, 'video') })
  }
  async function execute(value: ResearchInput, signal: AbortSignal, webEnabled = true, decide?: SuningDecide, xianyuDecide?: XianyuDecide, onExecutionStart?: () => void): Promise<ResearchResult> {
    const input = normalizeResearchInput(researchInputSchema.parse(value))
    await load()
    if (signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
    if (input.action === 'sources') return { action: input.action, status: 'success', sourceResults: [], channels: channels() }
    if (managing) throw new ResearchError('BUSY', '正在更新浏览器连接，请稍后重试。')
    const sources = [...new Set(input.sources ?? [])]
    if (!sources.length) throw new ResearchError('BAD_INPUT', '请指定要调研的渠道。')
    if (input.action !== 'search' && sources.length !== 1) throw new ResearchError('BAD_INPUT', '读取正文或评论时请指定一个渠道。')
    // Keep overlapping channel operations ordered while allowing disjoint channels to overlap.
    // A multi-channel request reserves every channel queue together, so two requests that
    // share only one channel cannot operate that channel concurrently.
    const queueKeys = [...sources].filter((source) => source !== 'xiaohongshu').sort()
    const previous = Promise.all(queueKeys.map((key) => queues.get(key) ?? Promise.resolve()))
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const currentQueue = previous.then(() => gate)
    for (const key of queueKeys) queues.set(key, currentQueue)
    pending++
    let abortWait: (() => void) | undefined
    // A cancelled caller does not execute after waiting behind an existing browser operation.
    try {
      await Promise.race([previous, new Promise<never>((_, reject) => {
        if (signal.aborted) reject(new ResearchError('CANCELLED', '调研已停止。'))
        else {
          abortWait = () => reject(new ResearchError('CANCELLED', '调研已停止。'))
          signal.addEventListener('abort', abortWait, { once: true })
        }
      })])
      if (abortWait) signal.removeEventListener('abort', abortWait)
      if (signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
      let executionStarted = false
      const markExecutionStart = () => {
        if (executionStarted) return
        executionStarted = true
        onExecutionStart?.()
      }
      const sourceResults: ResearchSourceResult[] = []
      for (const source of sources) {
        if (signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
        try {
          if (!webEnabled) throw new ResearchError('NETWORK_DISABLED', '本轮联网已关闭，请开启联网后再调研。')
          if (source !== 'xiaohongshu' && source !== 'jd' && source !== 'suning' && source !== 'xianyu' && source !== 'bilibili') throw new ResearchError('UNSUPPORTED', sourceLabels[source] + '尚未实现，不影响其他渠道。')
          const inputError = channelInputError(source, input)
          if (inputError) throw inputError
          if (input.action === 'subtitle' && source !== 'bilibili') throw new ResearchError('UNSUPPORTED', '字幕动作当前仅支持B站。')
          if (source !== 'bilibili' && (input.page !== undefined || input.language !== undefined || input.parentCommentId !== undefined || input.subtitleOffset !== undefined)) throw new ResearchError('BAD_INPUT', '分P、字幕语言和父评论参数仅用于B站。')
          const result = await (source === 'bilibili' ? bilibili(input, signal, markExecutionStart) : source === 'xianyu' ? xianyu(input, signal, xianyuDecide, markExecutionStart) : source === 'jd' ? jd(input, signal, markExecutionStart) : source === 'suning' ? suning(input, signal, decide, markExecutionStart) : xiaohongshu(input, signal, markExecutionStart))
          Object.assign(channelStates[source], { state: 'ready', message: '最近一次' + sourceLabels[source] + '查询成功。', checkedAt: new Date(now()).toISOString(), lastSuccessAt: new Date(now()).toISOString(), retryAfter: undefined })
          await saveBinding().catch(() => undefined)
          sourceResults.push({ source, status: 'success', fetchedAt: new Date(now()).toISOString(), ...result })
        } catch (error) {
          if (signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
          const failure = sourceError(error, source)
          if ((source === 'xiaohongshu' || source === 'jd' || source === 'suning' || source === 'xianyu' || source === 'bilibili') && !['NETWORK_DISABLED', 'UNSUPPORTED'].includes(failure.code)) failState(source, failure)
          if (failure.code === 'RATE_LIMITED') await saveBinding().catch(() => undefined)
          sourceResults.push({ source, status: 'failed', fetchedAt: new Date(now()).toISOString(), items: [], returnedCount: 0, completeness: 'unknown', warnings: [],
            error: { code: failure.code, message: failure.message, userAction: failure.userAction, ...(failure.code === 'RATE_LIMITED' && (source === 'jd' || source === 'xiaohongshu' || source === 'suning' || source === 'xianyu' || source === 'bilibili') ? { retryAfter: channelStates[source].retryAfter } : {}) } })
        }
      }
      const successes = sourceResults.filter((entry) => entry.status === 'success').length
      return { action: input.action, status: successes === sources.length ? 'success' : successes ? 'partial' : 'failed', sourceResults }
    } finally {
      if (abortWait) signal.removeEventListener('abort', abortWait)
      pending--
      release()
      for (const key of queueKeys) if (queues.get(key) === currentQueue) queues.delete(key)
    }
  }
  return { status, command, execute, xhs,
    async channelState(source: ConnectedResearchSource) { await load(); return { ...channelStates[source] } },
    dispose: async () => { await Promise.all([browser.dispose(), xianyuBrowser.dispose(), xhsPool.dispose()]) } }
}
export type ResearchService = ReturnType<typeof createResearchService>
