import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { researchInputSchema, researchSources, sourceLabels, type ResearchInput, type ResearchSource, type ResearchResult, type ResearchSourceResult, type ResearchItem, type ResearchStatus, type ResearchChannel, type ResearchProfile, type ResearchCommand } from './research-contract.js'
import { createOpenCliRuntime, updateOpenCliService, ResearchError, type CliRun } from './research-runtime.mjs'

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const valueText = (value: unknown, limit = 1000) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, limit) : ''
const sourceError = (error: unknown): ResearchError => error instanceof ResearchError ? error : new ResearchError('UPSTREAM_BROKEN', '小红书查询失败，请检查连接后重试。')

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
export function safeResearchInput(input: ResearchInput) {
  if (!input.target?.startsWith('https://')) return input
  try {
    const url = new URL(input.target)
    url.username = ''; url.password = ''; url.search = ''; url.hash = ''
    return { ...input, target: url.href }
  } catch { return { ...input, target: '无效笔记链接' } }
}

export function createResearchService(profile: string, options: { run?: CliRun; prepare?: () => Promise<void>; searchInterval?: number; now?: () => number } = {}) {
  const runtime = createOpenCliRuntime(profile)
  const run = options.run ?? runtime.run
  const now = options.now ?? Date.now
  const statePath = join(profile, 'research', 'connection.json')
  const refs = new Map<string, { url: string; profileId: string }>()
  let binding: string | undefined
  let loaded = false
  let loading: Promise<void> | undefined
  let managing = false
  let queue: Promise<void> = Promise.resolve()
  let pending = 0
  let nextSearch = 0
  let channel: ResearchChannel = { source: 'xiaohongshu', label: '小红书', implemented: true, actions: ['search', 'read', 'comments'], state: 'not_configured', message: '请先连接浏览器并登录小红书。' }

  async function load() {
    if (loaded) return
    await (loading ??= (async () => {
      try {
        const saved = JSON.parse(await readFile(statePath, 'utf8'))
        if (typeof saved.profileId === 'string' && saved.profileId.length <= 200) binding = saved.profileId
        if (typeof saved.retryAfter === 'string' && Date.parse(saved.retryAfter) > now()) channel.retryAfter = saved.retryAfter
      } catch { /* First launch or a damaged local binding does not block other tools. */ }
      loaded = true
      if (binding) channel = { ...channel, profileId: binding, state: channel.retryAfter ? 'rate_limited' : 'unknown', message: channel.retryAfter ? '小红书仍在限流冷却期，请稍后再试。' : '已保存浏览器连接，登录状态将在实际查询时确认。' }
    })())
  }
  function channels(): ResearchChannel[] {
    return researchSources.map((source) => source === 'xiaohongshu' ? { ...channel } : { source, label: sourceLabels[source], implemented: false, actions: [], state: 'unavailable', message: '此分支尚未实现该渠道，不影响小红书使用。' })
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
    const connection = await profiles()
    if (connection.daemonStale) {
      channel = { ...channel, state: 'not_configured', message: '浏览器连接服务需要更新。安装扩展和打开浏览器仍可继续，连接前请点击“更新连接服务”。' }
    } else if (!binding) {
      channel = { ...channel, state: 'not_configured', message: '请先选择并连接浏览器，再由本人登录小红书。' }
    } else if (binding && !connection.profiles.some((entry) => entry.id === binding && entry.connected)) {
      channel = { ...channel, state: 'not_configured', message: '所选浏览器未连接，请打开专用浏览器并刷新。' }
    } else if (binding && channel.state === 'not_configured') {
      channel = { ...channel, state: 'unknown', message: '浏览器已连接，登录状态将在查询时确认。' }
    }
    return { ...connection, channels: channels() }
  }
  async function saveBinding() {
    await mkdir(join(profile, 'research'), { recursive: true })
    const temp = statePath + '.tmp'
    await writeFile(temp, JSON.stringify({ version: 1, profileId: binding, retryAfter: channel.retryAfter }), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, statePath)
  }
  async function requireConnection() {
    if (!binding) throw new ResearchError('NEED_SETUP', '请先选择并连接浏览器。')
    const current = await profiles()
    if (current.daemonStale) throw new ResearchError('NEED_SETUP', '浏览器连接服务需要更新，请先结束其他 OpenCLI 任务，再在调研渠道中点击“更新连接服务”。')
    if (!current.profiles.some((entry) => entry.id === binding && entry.connected)) throw new ResearchError('NEED_SETUP', '所选浏览器已断开，请打开专用浏览器并刷新连接。')
  }
  async function command(command: ResearchCommand): Promise<ResearchStatus> {
    await load()
    if (command.method === 'status') return status()
    if (pending || managing) throw new ResearchError('BUSY', '正在调研或更新连接，请等待完成后再更改连接。')
    managing = true
    try {
      if (command.method === 'prepare') {
        // Refresh reports a stale service as a recoverable status, not an IPC error.
        if (!(await profiles()).daemonStale) await (options.prepare ?? runtime.prepare)()
      } else if (command.method === 'updateService') {
        await updateOpenCliService(run, options.prepare ?? runtime.prepare)
      } else if (command.method === 'bind') {
        const current = await profiles()
        if (!current.profiles.some((entry) => entry.id === command.profileId && entry.connected)) throw new ResearchError('NEED_SETUP', '这个浏览器连接已不可用，请刷新列表。')
        binding = command.profileId
        refs.clear()
        channel = { ...channel, profileId: binding, state: channel.retryAfter ? 'rate_limited' : 'unknown', message: '浏览器已连接。请本人登录小红书，再开始搜索。', lastSuccessAt: undefined }
        await saveBinding()
      } else if (command.method === 'disconnect') {
        binding = undefined
        refs.clear()
        channel = { ...channel, profileId: undefined, state: 'not_configured', message: '已断开小红书渠道，浏览器登录资料仍保留。', lastSuccessAt: undefined }
        await saveBinding()
      } else if (command.method === 'login') {
        await requireConnection()
        // Opens a page only on an explicit UI action; it does not type credentials or wait for login.
        await run(['browser', '--session', 'shop-research-login', '--window', 'foreground', 'open', 'https://www.xiaohongshu.com/explore'], { profileId: binding, timeout: 20_000 })
        channel = { ...channel, state: 'unknown', message: '请在浏览器中本人完成登录或验证，然后回到店知查询。' }
      } else if (command.method === 'openReference') {
        const saved = refs.get(command.refId)
        if (!saved || saved.profileId !== binding) throw new ResearchError('NOT_FOUND', '此来源引用已过期，请重新搜索后打开。')
        await requireConnection()
        await run(['browser', '--session', 'shop-research-evidence', '--window', 'foreground', 'open', saved.url], { profileId: binding, timeout: 20_000 })
      }
      return await status()
    } finally { managing = false }
  }
  function failState(error: ResearchError) {
    channel = { ...channel, checkedAt: new Date(now()).toISOString(), message: error.message,
      state: error.code === 'NEED_LOGIN' ? 'needs_login' : error.code === 'PLATFORM_BLOCKED' ? 'verification_required' : error.code === 'RATE_LIMITED' ? 'rate_limited' : error.code === 'NEED_SETUP' ? 'not_configured' : error.code === 'CANCELLED' || error.code === 'BAD_INPUT' || error.code === 'NOT_FOUND' ? channel.state : 'unavailable' }
    if (error.code === 'RATE_LIMITED') channel.retryAfter = new Date(now() + 60 * 60_000).toISOString()
  }
  function ref(url: string) {
    const refId = randomUUID()
    while (refs.size >= 300) refs.delete(refs.keys().next().value!)
    refs.set(refId, { url, profileId: binding! })
    return refId
  }
  function resolveTarget(target?: string) {
    if (!target) throw new ResearchError('BAD_INPUT', '读取正文或评论需要笔记链接或搜索结果的 refId。')
    const saved = refs.get(target)
    if (saved) {
      if (saved.profileId !== binding) throw new ResearchError('NOT_FOUND', '浏览器连接已改变，请重新搜索。')
      return saved.url
    }
    if (!target.startsWith('https://')) throw new ResearchError('NOT_FOUND', '笔记引用已失效，请重新搜索。')
    return noteUrl(target)
  }
  async function xiaohongshu(input: ResearchInput, signal: AbortSignal): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
    if (!binding) throw new ResearchError('NEED_SETUP', '小红书尚未连接浏览器。', '请在“调研渠道”中连接小红书。')
    if (input.kind !== 'note') throw new ResearchError('UNSUPPORTED', '小红书渠道当前支持笔记搜索、正文和笔记评论。')
    if (channel.retryAfter && now() < Date.parse(channel.retryAfter)) throw new ResearchError('RATE_LIMITED', '小红书仍在限流冷却期，请稍后再试。')
    if (channel.state === 'verification_required') throw new ResearchError('PLATFORM_BLOCKED', '请先在浏览器中完成验证，再通过登录入口恢复查询。')
    if (channel.state === 'needs_login') throw new ResearchError('NEED_LOGIN', '请先通过调研渠道打开小红书，由本人登录后再查询。')
    await requireConnection()
    let target: string | undefined
    let args: string[]
    const requestedLimit = input.action === 'search' ? Math.min(input.limit ?? 5, 20) : input.limit ?? 20
    if (input.action === 'search') {
      if (!input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
      await delay(Math.max(0, nextSearch - now()), undefined, { signal })
      nextSearch = now() + (options.searchInterval ?? 10_000)
      args = ['xiaohongshu', 'search', input.query, '--limit', String(requestedLimit)]
      if (input.sort) args.push('--sort', input.sort)
      if (input.publishTime) args.push('--publish-time', input.publishTime)
    } else {
      target = resolveTarget(input.target)
      args = input.action === 'read' ? ['xiaohongshu', 'note', target] : ['xiaohongshu', 'comments', target, '--limit', String(requestedLimit), '--with-replies', String(input.withReplies ?? true)]
    }
    args.push('--window', 'background', '--site-session', 'ephemeral', '--keep-tab', 'false')
    const response = await run(args, { profileId: binding, signal, timeout: input.action === 'comments' ? 80_000 : 60_000 })
    signal.throwIfAborted()
    if (!Array.isArray(response)) throw new ResearchError('UPSTREAM_BROKEN', '小红书数据结构发生变化，未取得可核验结果。')
    if (input.action === 'read') {
      const fields = Object.fromEntries(response.map((entry) => { const row = record(entry); return [valueText(row.field), row.value] }))
      const fullText = fields['content'] ?? fields['正文'] ?? fields['描述'] ?? fields['desc'] ?? fields['description']
      const text = valueText(fullText, 16_000)
      const title = valueText(fields['标题'] ?? fields['title'], 200)
      if (!text && !title) throw new ResearchError('UPSTREAM_BROKEN', '没有读到笔记正文，请核对页面。')
      return { items: [{ refId: ref(target!), source: 'xiaohongshu', kind: 'note', url: publicNoteUrl(target!), title, text, author: valueText(fields['作者'] ?? fields['author'], 100) || undefined, truncated: typeof fullText === 'string' && fullText.length > 16_000 }],
        scope: 'note_text', completeness: 'partial', returnedCount: 1, warnings: ['仅读取文字；未解析图片或视频。'] }
    }
    const items: ResearchItem[] = []
    for (const entry of response) {
      const row = record(entry)
      if (input.action === 'search') {
        const title = valueText(row.title, 200)
        if (!title || typeof row.url !== 'string') continue
        let url: string
        try { url = noteUrl(row.url) } catch { continue }
        items.push({ refId: ref(url), source: 'xiaohongshu', kind: 'note', title, url: publicNoteUrl(url), author: valueText(row.author, 100) || undefined, publishedAt: valueText(row.published_at, 100) || undefined, likes: valueText(row.likes, 40) || undefined })
      } else {
        const text = valueText(row.text, 800)
        if (!text) continue
        items.push({ refId: ref(target!), source: 'xiaohongshu', kind: 'comment', url: publicNoteUrl(target!), text,
          author: valueText(row.author, 100) || undefined, publishedAt: valueText(row.time, 100) || undefined, likes: valueText(row.likes, 40) || undefined,
          isReply: row.is_reply === true, replyTo: valueText(row.reply_to, 100) || undefined, truncated: typeof row.text === 'string' && row.text.length > 800 })
      }
      if (items.length >= (input.action === 'search' ? requestedLimit : 100)) break
    }
    if (response.length && !items.length) throw new ResearchError('UPSTREAM_BROKEN', '页面返回了结果，但无法读取有效笔记或评论，请检查页面结构。')
    return { items, scope: input.action === 'search' ? 'search_results' : 'loaded_comments', completeness: 'partial', requestedLimit, returnedCount: items.length,
      warnings: input.action === 'comments' ? ['仅返回已加载的顶级评论及部分回复，不能视为全部评论；时间为页面显示文字。'] : ['搜索样本不代表全站或本地总体；缺失的日期与地点未补猜。'] }
  }
  async function execute(value: ResearchInput, signal: AbortSignal, webEnabled = true): Promise<ResearchResult> {
    const input = researchInputSchema.parse(value)
    await load()
    if (input.action === 'sources') return { action: input.action, status: 'success', sourceResults: [], channels: channels() }
    if (managing) throw new ResearchError('BUSY', '正在更新浏览器连接，请稍后重试。')
    const sources = [...new Set(input.sources ?? [])]
    if (!sources.length) throw new ResearchError('BAD_INPUT', '请指定要调研的渠道。')
    if (input.action !== 'search' && sources.length !== 1) throw new ResearchError('BAD_INPUT', '读取正文或评论时请指定一个渠道。')
    const previous = queue
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    queue = previous.then(() => gate)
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
      signal.throwIfAborted()
      const sourceResults: ResearchSourceResult[] = []
      for (const source of sources) {
        signal.throwIfAborted()
        try {
          if (!webEnabled) throw new ResearchError('NETWORK_DISABLED', '本轮联网已关闭，请开启联网后再调研。')
          if (source !== 'xiaohongshu') throw new ResearchError('UNSUPPORTED', sourceLabels[source] + '尚未在此分支实现，不影响其他渠道。')
          const result = await xiaohongshu(input, signal)
          channel = { ...channel, state: 'ready', message: '最近一次小红书查询成功。', checkedAt: new Date(now()).toISOString(), lastSuccessAt: new Date(now()).toISOString(), retryAfter: undefined }
          sourceResults.push({ source, status: 'success', fetchedAt: new Date(now()).toISOString(), ...result })
        } catch (error) {
          if (signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
          const failure = sourceError(error)
          if (source === 'xiaohongshu' && !['NETWORK_DISABLED', 'UNSUPPORTED'].includes(failure.code)) failState(failure)
          if (failure.code === 'RATE_LIMITED') await saveBinding().catch(() => undefined)
          sourceResults.push({ source, status: 'failed', fetchedAt: new Date(now()).toISOString(), items: [], returnedCount: 0, completeness: 'unknown', warnings: [],
            error: { code: failure.code, message: failure.message, userAction: failure.userAction, ...(failure.code === 'RATE_LIMITED' ? { retryAfter: channel.retryAfter } : {}) } })
        }
      }
      const successes = sourceResults.filter((entry) => entry.status === 'success').length
      return { action: input.action, status: successes === sources.length ? 'success' : successes ? 'partial' : 'failed', sourceResults }
    } finally {
      if (abortWait) signal.removeEventListener('abort', abortWait)
      pending--
      release()
    }
  }
  return { status, command, execute }
}
export type ResearchService = ReturnType<typeof createResearchService>
