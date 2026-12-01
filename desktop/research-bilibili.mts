import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ResearchInput, ResearchItem, ResearchSourceResult } from './research-contract.js'
import { cliError, ResearchError, type CliRun } from './research-runtime.mjs'

const bvPattern = /^BV[0-9A-Za-z]{10}$/
const text = (v: unknown, max = 1000) => typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : ''
const number = (v: unknown) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const broken = () => new ResearchError('UPSTREAM_BROKEN', 'B站返回结构异常或资料身份不匹配，未采用结果。')
const date = (v: unknown) => { const n = number(v); return n && n < 253402300800 ? new Date(n * 1000).toISOString() : undefined }

export function bilibiliVideoUrl(target: string) {
  if (bvPattern.test(target)) return 'https://www.bilibili.com/video/' + target
  let url: URL
  try { url = new URL(target) } catch { throw new ResearchError('BAD_INPUT', '请使用B站视频 BV 号、搜索引用或完整 HTTPS 视频链接。') }
  const id = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/)?.[1]
  if (url.protocol !== 'https:' || !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname) || url.port || url.username || url.password || !id) {
    throw new ResearchError('BAD_INPUT', '请使用 bilibili.com 的完整视频链接；暂不支持短链、番剧或用户主页。')
  }
  const part = url.searchParams.get('p')
  if (part !== null && (!/^[1-9]\d{0,3}$/.test(part) || Number(part) > 1000)) throw new ResearchError('BAD_INPUT', 'B站分P序号无效。')
  return 'https://www.bilibili.com/video/' + id + (part ? '?p=' + part : '')
}

/** Reuse upstream WBI signing, but validate the raw search envelope before the
 * upstream search mapper can turn a nonzero API code into an empty list. */
async function searchVideos(input: ResearchInput, run: CliRun, profileId: string, signal: AbortSignal) {
  const session = 'shop-research-bilibili-' + randomUUID()
  const scope = ['browser', '--session', session, '--window', 'background']
  const call = (args: string[], timeout = 20_000) => run([...scope, ...args], { profileId, source: 'bilibili', signal, timeout })
  try {
    await call(['open', 'https://www.bilibili.com/'])
    const require = createRequire(import.meta.url)
    const utilsUrl = pathToFileURL(resolve(dirname(require.resolve('@jackwener/opencli')), '../../clis/bilibili/utils.js')).href
    const { wbiSign } = await import(utilsUrl)
    const params = await wbiSign({ evaluate: async (script: string) => {
      const nav = record(await call(['eval', script]))
      const keys = record(record(nav.data).wbi_img)
      // Anonymous nav returns -101 with usable public WBI keys; it is not a
      // search login gate. Other nonzero codes must retain their real meaning.
      if (nav.code !== 0 && nav.code !== -101) throw cliError({ error: { code: 'COMMAND_EXEC', message: String(nav.code) + ' ' + text(nav.message) } }, 'bilibili')
      if (!text(keys.img_url) || !text(keys.sub_url)) throw broken()
      return nav
    } }, { search_type: 'video', keyword: input.query, page: 1 })
    const url = 'https://api.bilibili.com/x/web-interface/wbi/search/type?' + new URLSearchParams(params).toString().replace(/\+/g, '%20')
    const payload = record(await call(['eval', `async () => { const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' }); return { httpStatus: r.status, payload: await r.json() }; }`]))
    const http = number(payload.httpStatus)
    const data = record(payload.payload)
    if (http === 429) throw new ResearchError('RATE_LIMITED', 'B站搜索受到限流，请稍后再试。')
    if (http === 412) throw new ResearchError('PLATFORM_BLOCKED', 'B站要求安全验证。', '请在调研渠道打开B站，由本人处理验证。')
    if (http !== 200 || typeof data.code !== 'number') throw broken()
    if (data.code !== 0) throw cliError({ error: { code: 'COMMAND_EXEC', message: String(data.code) + ' ' + text(data.message) } }, 'bilibili')
    const rows = record(data.data).result
    if (!Array.isArray(rows)) throw broken()
    return rows.map((v) => {
      const row = record(v)
      return { ...row, title: text(row.title).replace(/<[^>]*>/g, ''), url: bvPattern.test(text(row.bvid)) ? 'https://www.bilibili.com/video/' + row.bvid : '', pubdate_ts: row.pubdate, duration_sec: typeof row.duration === 'string' && /^\d+:\d{2}(?::\d{2})?$/.test(row.duration) ? row.duration.split(':').reduce((n, s) => n * 60 + Number(s), 0) : undefined, plays: row.play, likes: row.like, desc: row.description }
    })
  } finally {
    // Cleanup has its own bounded lifetime even when the caller cancelled.
    await run([...scope, 'close'], { profileId, source: 'bilibili', timeout: 5000 }).catch(() => undefined)
  }
}

export async function researchBilibili(input: ResearchInput, options: {
  run: CliRun; profileId: string; signal: AbortSignal; target?: string; ref: (url: string) => string
}): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
  const { action } = input
  if (!['search', 'read', 'comments', 'subtitle'].includes(action)) throw new ResearchError('UNSUPPORTED', 'B站不支持此动作。')
  if (input.sort !== undefined || input.publishTime !== undefined || input.withReplies !== undefined) throw new ResearchError('BAD_INPUT', 'B站暂不支持排序、发布日期或自动展开回复；读取楼中楼请使用 parentCommentId。')
  if ((input.page !== undefined && !['read', 'subtitle'].includes(action)) || ((input.language !== undefined || input.subtitleOffset !== undefined) && action !== 'subtitle') || (input.parentCommentId !== undefined && action !== 'comments')) throw new ResearchError('BAD_INPUT', '分P仅用于详情或字幕，language/subtitleOffset仅用于字幕，parentCommentId仅用于评论。')
  if (action === 'search' && !input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
  const requestedLimit = input.limit ?? (action === 'search' ? 5 : action === 'subtitle' ? 50 : 20)
  const limit = Math.min(requestedLimit, action === 'search' ? 20 : 50)
  const timeout = AbortSignal.timeout(60_000)
  const signal = AbortSignal.any([options.signal, timeout])
  try {
    let url = action === 'search' ? '' : bilibiliVideoUrl(options.target!)
    const id = url ? new URL(url).pathname.split('/')[2] : ''
    const linkedPart = url ? Number(new URL(url).searchParams.get('p') ?? 1) : 1
    const part = input.page ?? linkedPart
    if (url && action !== 'comments') url = 'https://www.bilibili.com/video/' + id + (part > 1 ? '?p=' + part : '')
    const args = ['bilibili', action === 'read' ? 'video' : action, id]
    if (action === 'read' || action === 'subtitle') args.push('--page', String(part))
    if (action === 'subtitle' && input.language) args.push('--lang', input.language)
    if (action === 'comments') {
      args.push('--limit', String(limit))
      if (input.parentCommentId) args.push('--parent', input.parentCommentId)
    }
    args.push('--window', 'background', '--site-session', 'ephemeral', '--keep-tab', 'false')
    const response = action === 'search'
      ? await searchVideos(input, options.run, options.profileId, signal)
      : await options.run(args, { profileId: options.profileId, source: 'bilibili', signal, timeout: 55_000 })
    signal.throwIfAborted()
    if (!Array.isArray(response)) throw broken()
    const warnings: string[] = []
    const items: ResearchItem[] = []
    const base = (kind: ResearchItem['kind'], link = url): ResearchItem => ({ refId: options.ref(link), source: 'bilibili', kind, url: link, videoId: link ? new URL(link).pathname.split('/')[2] : undefined })
    if (action === 'read') {
      const fields = Object.fromEntries(response.map(v => { const r = record(v); return [text(r.field), r.value] }))
      if (fields.bvid !== id || !text(fields.title) || Number(fields.page) !== part) throw broken()
      items.push({ ...base('video'), title: text(fields.title, 500), text: text(fields.description, 16_000), author: text(fields.author, 200) || undefined, publishedAt: date(fields.pubdate_ts), durationSeconds: number(fields.duration_sec), part, partCount: number(fields.parts), views: number(fields.view), likes: number(fields.like), favorites: number(fields.favorite), commentCount: number(fields.reply), truncated: text(fields.description, 16_001).length > 16_000 })
      warnings.push('仅读取视频元信息和简介，尚未读取字幕、音频或画面；播放量不能等同销量或客流。')
    } else if (action === 'search') {
      for (const value of response.slice(0, limit)) {
        const row = record(value)
        let link: string
        try { link = bilibiliVideoUrl(text(row.url)) } catch { throw broken() }
        if (!text(row.title)) throw broken()
        items.push({ ...base('video', link), title: text(row.title, 500), text: text(row.desc, 1000), author: text(row.author, 200) || undefined, publishedAt: date(row.pubdate_ts), durationSeconds: number(row.duration_sec), views: number(row.plays), likes: number(row.likes), favorites: number(row.favorites) })
      }
      warnings.push('仅返回当前搜索页样本，结果顺序由平台决定；尚未读取视频字幕或画面。')
    } else if (action === 'comments') {
      for (const value of response.slice(0, limit)) {
        const row = record(value)
        if (!/^[1-9]\d*$/.test(text(row.rpid)) || !text(row.text)) throw broken()
        items.push({ ...base('comment'), commentId: text(row.rpid), parentKind: 'video', parentId: id, text: text(row.text, 4000), author: text(row.author, 200) || undefined, publishedAt: /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(text(row.time)) ? text(row.time).replace(' ', 'T') + ':00Z' : undefined, likes: number(row.likes), isReply: !!input.parentCommentId, replyTo: input.parentCommentId, truncated: text(row.text, 4001).length > 4000 })
      }
      warnings.push('仅返回当前接口页的评论样本，不能视为全部评论或完整回复树；时间按上游 UTC 返回值记录。')
    } else {
      const offset = input.subtitleOffset ?? 0
      if (response.length && offset >= response.length) throw new ResearchError('BAD_INPUT', '字幕起始片段已超出当前轨道范围。')
      for (const value of response.slice(offset, offset + limit)) {
        const row = record(value)
        const from = /^\d+(?:\.\d+)?s$/.test(text(row.from)) ? Number(text(row.from).slice(0, -1)) : undefined
        const to = /^\d+(?:\.\d+)?s$/.test(text(row.to)) ? Number(text(row.to).slice(0, -1)) : undefined
        if (from === undefined || to === undefined || to < from || !text(row.content) || !text(row.language)) throw broken()
        items.push({ ...base('subtitle'), parentKind: 'video', parentId: id, part, text: text(row.content, 4000), fromSeconds: from, toSeconds: to, subtitleLanguage: text(row.language, 32), subtitleType: row.track_type === 'ai' || row.track_type === 'cc' ? row.track_type : 'unknown', truncated: text(row.content, 4001).length > 4000 })
      }
      if (input.language && items.some(i => i.subtitleLanguage !== input.language)) throw new ResearchError('NOT_FOUND', '未取得指定语言的字幕，未采用上游自动回退的其他语言。')
      warnings.push('仅读取指定分P的一条字幕轨道，未分析视频画面；智能字幕可能存在识别错误。')
      if (offset > 0 || response.length > limit) warnings.push(`字幕共返回 ${response.length} 个片段，本次从第 ${offset + 1} 个起展示 ${items.length} 个；不能视为完整视频逐字稿。`)
    }
    if (action !== 'search' && !items.length) throw new ResearchError('NOT_FOUND', action === 'subtitle' ? '未取得字幕正文，不能据此断言视频没有字幕。' : 'B站未返回可读取的资料。')
    if (limit < requestedLimit) warnings.push(`本次最多返回 ${limit} 条，请求 ${requestedLimit} 条。`)
    if (items.some(item => item.truncated)) warnings.push('部分文字已截断，详见 truncated 标记。')
    const nextOffset = (input.subtitleOffset ?? 0) + items.length
    return { items, scope: action === 'search' ? 'search_results' : action === 'read' ? 'video_details' : action === 'comments' ? 'loaded_comments' : 'video_subtitle', completeness: 'partial', requestedLimit: action === 'read' ? undefined : requestedLimit, returnedCount: items.length, warnings, ...(action === 'comments' ? { loadedCount: items.length } : {}), ...(action === 'subtitle' ? { totalSegments: response.length, nextSubtitleOffset: nextOffset < response.length ? nextOffset : undefined } : {}) }
  } catch (error) {
    if (options.signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
    if (timeout.aborted) throw new ResearchError('TIMEOUT', 'B站查询超时，已停止等待。')
    if (error instanceof ResearchError) throw error
    throw new ResearchError('UPSTREAM_BROKEN', 'B站执行失败，未取得可核验资料。')
  }
}
