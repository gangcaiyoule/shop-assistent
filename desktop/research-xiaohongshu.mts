import type { ResearchInput, ResearchItem, ResearchSourceResult } from './research-contract.js'
import { ResearchError } from './research-runtime.mjs'
import { xhsData, type XhsRuntime } from './xiaohongshu-runtime.mjs'

const record = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {}
const text = (v: unknown, limit = 1000) => typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, limit) : ''
const sort = { comprehensive: '综合', latest: '最新', 'most-liked': '最多点赞', 'most-commented': '最多评论', 'most-collected': '最多收藏' }
const time = { anytime: '不限', day: '一天内', week: '一周内', 'half-year': '半年内' }

export async function researchXiaohongshu(input: ResearchInput, options: { runtime: XhsRuntime; signal: AbortSignal; target?: string; ref: (url: string) => string }): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
  const limit = Math.min(input.limit ?? (input.action === 'search' ? 5 : 20), 50)
  const items: ResearchItem[] = []
  const publicUrl = (id: string) => 'https://www.xiaohongshu.com/explore/' + encodeURIComponent(id)
  if (input.action === 'search') {
    if (!input.query) throw new ResearchError('BAD_INPUT', '搜索需要关键词。')
    const data = record(xhsData(await options.runtime.call('search_feeds', { keyword: input.query, filters: { sort_by: sort[input.sort ?? 'comprehensive'], publish_time: time[input.publishTime ?? 'anytime'], note_type: '不限', search_scope: '不限', location: '不限' } }, options.signal)))
    if (!Array.isArray(data.feeds)) throw new ResearchError('UPSTREAM_BROKEN', '小红书搜索结构发生变化，未取得有效笔记列表。')
    for (const entry of data.feeds) {
      const row = record(entry), card = record(row.noteCard)
      const id = text(row.id, 100), token = text(row.xsecToken, 4096)
      if (!id || !token || !card.displayTitle) continue
      const url = publicUrl(id)
      items.push({ refId: options.ref(url + '?xsec_token=' + encodeURIComponent(token)), source: 'xiaohongshu', kind: 'note', url, title: text(card.displayTitle, 200), author: text(record(card.user).nickname, 100), likes: text(record(card.interactInfo).likedCount, 40) })
      if (items.length >= limit) break
    }
    if (data.feeds.some((entry: unknown) => record(entry).noteCard) && !items.length) throw new ResearchError('UPSTREAM_BROKEN', '搜索返回了笔记，但缺少可读取的链接参数，请检查上游版本。')
    return { items, returnedCount: items.length, requestedLimit: limit, scope: 'search_results', completeness: 'partial', warnings: ['搜索样本不代表全站或本地总体；缺失日期未补猜。'] }
  }
  const url = new URL(options.target!)
  const id = url.pathname.split('/').filter(Boolean).at(-1)!
  const data = record(xhsData(await options.runtime.call('get_feed_detail', { feed_id: id, xsec_token: url.searchParams.get('xsec_token'), load_all_comments: input.action === 'comments',
    ...(input.action === 'comments' ? { limit, click_more_replies: input.withReplies ?? true, reply_limit: limit, scroll_speed: 'normal' } : {}) }, options.signal)))
  const detail = record(data.data ?? data)
  const note = record(detail.note)
  if (input.action === 'read') {
    if (!note.title && !note.desc) throw new ResearchError('UPSTREAM_BROKEN', '没有读到有效笔记正文。')
    items.push({ refId: options.ref(options.target!), source: 'xiaohongshu', kind: 'note', url: publicUrl(id), title: text(note.title, 200), text: text(note.desc, 16_000), author: text(record(note.user).nickname, 100), truncated: typeof note.desc === 'string' && note.desc.length > 16_000 })
    return { items, returnedCount: 1, scope: 'note_text', completeness: 'partial', warnings: ['仅读取文字；未解析图片或视频。'] }
  }
  const comments = record(detail.comments)
  if (!Array.isArray(comments.list)) throw new ResearchError('UPSTREAM_BROKEN', '没有取得有效评论列表，不能视为零评论。')
  function add(entry: unknown, parent?: Record<string, any>) {
    const row = record(entry)
    if (!row.content || items.length >= limit) return
    items.push({ refId: options.ref(options.target!), source: 'xiaohongshu', kind: 'comment', url: publicUrl(id), text: text(row.content, 2000), commentId: text(row.id, 100), author: text(record(row.userInfo).nickname, 100), likes: text(row.likeCount, 40),
      isReply: !!parent, ...(parent ? { replyTo: text(record(parent.userInfo).nickname, 100) } : {}), truncated: typeof row.content === 'string' && row.content.length > 2000 })
    if (!parent && input.withReplies !== false && Array.isArray(row.subComments)) for (const child of row.subComments) add(child, row)
  }
  for (const entry of comments.list) add(entry)
  return { items, requestedLimit: limit, returnedCount: items.length, scope: 'loaded_comments', completeness: 'partial', warnings: ['仅返回已加载评论及部分回复，不能视为全部评论。'] }
}
