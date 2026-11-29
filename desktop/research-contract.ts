import { z } from 'zod'

export const researchSources = ['taobao', 'jd', 'xiaohongshu', 'dianping', 'suning'] as const
export type ResearchSource = typeof researchSources[number]
export const sourceLabels: Record<ResearchSource, string> = { taobao: '淘宝', jd: '京东', xiaohongshu: '小红书', dianping: '大众点评', suning: '苏宁易购' }
export type ResearchCode = 'NEED_SETUP' | 'NEED_LOGIN' | 'PLATFORM_BLOCKED' | 'RATE_LIMITED' | 'UNSUPPORTED' | 'NOT_FOUND' | 'TIMEOUT' | 'CANCELLED' | 'UPSTREAM_BROKEN' | 'BAD_INPUT' | 'NETWORK_DISABLED' | 'BUSY'
export type ResearchState = 'not_configured' | 'unknown' | 'ready' | 'needs_login' | 'verification_required' | 'rate_limited' | 'unavailable'
export type ResearchProfile = { id: string; label: string; connected: boolean }
export type ResearchChannel = {
  source: ResearchSource; label: string; implemented: boolean; actions: string[]; state: ResearchState
  message: string; profileId?: string; checkedAt?: string; lastSuccessAt?: string; retryAfter?: string
}
export type ResearchStatus = { channels: ResearchChannel[]; profiles: ResearchProfile[]; daemonRunning: boolean; daemonStale?: boolean }
export type ResearchItem = {
  refId: string; source: ResearchSource; kind: 'note' | 'comment'; title?: string; url: string
  text?: string; author?: string; publishedAt?: string; likes?: string | number
  isReply?: boolean; replyTo?: string; truncated?: boolean
}
export type ResearchSourceResult = {
  source: ResearchSource; status: 'success' | 'failed'; items: ResearchItem[]; fetchedAt: string
  scope?: 'search_results' | 'note_text' | 'loaded_comments'; completeness: 'partial' | 'unknown'
  requestedLimit?: number; returnedCount: number; warnings: string[]
  error?: { code: ResearchCode; message: string; userAction?: string; retryAfter?: string }
}
export type ResearchResult = {
  action: 'sources' | 'search' | 'read' | 'comments'; status: 'success' | 'partial' | 'failed'
  sourceResults: ResearchSourceResult[]; channels?: ResearchChannel[]
}
export const researchInputSchema = z.object({
  action: z.enum(['sources', 'search', 'read', 'comments']),
  sources: z.array(z.enum(researchSources)).min(1).max(5).optional(),
  kind: z.enum(['note', 'product', 'shop']).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  target: z.string().trim().min(1).max(4096).optional().describe('搜索返回的 refId，或含 xsec_token 的完整小红书笔记 HTTPS 链接。'),
  limit: z.number().int().min(1).max(50).optional(),
  sort: z.enum(['comprehensive', 'latest', 'most-liked', 'most-commented', 'most-collected']).optional(),
  publishTime: z.enum(['anytime', 'day', 'week', 'half-year']).optional(),
  withReplies: z.boolean().optional(),
}).strict()
export type ResearchInput = z.infer<typeof researchInputSchema>
export const researchCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('status') }),
  z.object({ method: z.literal('prepare') }),
  z.object({ method: z.literal('updateService') }),
  z.object({ method: z.literal('bind'), profileId: z.string().min(1).max(200) }),
  z.object({ method: z.literal('disconnect') }),
  z.object({ method: z.literal('login') }),
  z.object({ method: z.literal('openReference'), refId: z.string().uuid() }),
])
export type ResearchCommand = z.infer<typeof researchCommandSchema>
export type DesktopResearch = {
  status(): Promise<ResearchStatus>
  prepare(): Promise<ResearchStatus>
  updateService(): Promise<ResearchStatus>
  bind(profileId: string): Promise<ResearchStatus>
  disconnect(): Promise<ResearchStatus>
  login(): Promise<ResearchStatus>
  openReference(refId: string): Promise<ResearchStatus>
  openBrowser(page: 'login' | 'extension'): Promise<void>
}
