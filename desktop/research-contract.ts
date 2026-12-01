import { z } from 'zod'

import { connectedResearchSources, researchSources, type ConnectedResearchSource, type ResearchSource } from './research-sources.js'
export * from './research-sources.js'
export type ResearchCode = 'NEED_SETUP' | 'NEED_LOGIN' | 'PLATFORM_BLOCKED' | 'RATE_LIMITED' | 'UNSUPPORTED' | 'NOT_FOUND' | 'TIMEOUT' | 'CANCELLED' | 'UPSTREAM_BROKEN' | 'BAD_INPUT' | 'NETWORK_DISABLED' | 'BUSY'
export type ResearchState = 'not_configured' | 'unknown' | 'ready' | 'needs_login' | 'verification_required' | 'rate_limited' | 'unavailable'
export type ResearchProfile = { id: string; label: string; connected: boolean }
export type ResearchChannel = {
  source: ResearchSource; label: string; implemented: boolean; actions: string[]; state: ResearchState
  kinds?: ('note' | 'product')[]
  backend?: 'opencli' | 'playwright'
  message: string; profileId?: string; checkedAt?: string; lastSuccessAt?: string; retryAfter?: string
}
export type ResearchStatus = { channels: ResearchChannel[]; profiles: ResearchProfile[]; daemonRunning: boolean; daemonStale?: boolean; connectionMessage?: string }
export type ResearchItem = {
  refId: string; source: ResearchSource; kind: 'note' | 'product' | 'comment'; title?: string; url: string
  text?: string; author?: string; publishedAt?: string; likes?: string | number
  isReply?: boolean; replyTo?: string; truncated?: boolean
  location?: string; condition?: string;
  productId?: string; vendorId?: string; shop?: string; specs?: Record<string, string>
  price?: { text: string; currency: 'CNY'; conditions?: string; basis: 'page_display' }
  parentKind?: 'note' | 'product'; parentId?: string; rating?: string
}
export type ResearchSourceResult = {
  source: ResearchSource; status: 'success' | 'failed'; items: ResearchItem[]; fetchedAt: string
  scope?: 'search_results' | 'note_text' | 'product_details' | 'loaded_comments'; completeness: 'partial' | 'unknown'
  requestedLimit?: number; returnedCount: number; warnings: string[]
  loadedCount?: number; reportedTotal?: string
  error?: { code: ResearchCode; message: string; userAction?: string; retryAfter?: string }
}
export type ResearchResult = {
  action: 'sources' | 'search' | 'read' | 'comments'; status: 'success' | 'partial' | 'failed'
  sourceResults: ResearchSourceResult[]; channels?: ResearchChannel[]
}
export const researchInputSchema = z.object({
  action: z.enum(['sources', 'search', 'read', 'comments']),
  sources: z.array(z.enum(researchSources)).min(1).max(researchSources.length).optional(),
  kind: z.enum(['note', 'product', 'shop']).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  target: z.string().trim().min(1).max(4096).optional().describe('搜索返回的 refId，或完整京东／苏宁／闲鱼商品 HTTPS 链接／含 xsec_token 的小红书笔记 HTTPS 链接。'),
  limit: z.number().int().min(1).max(50).optional(),
  sort: z.enum(['comprehensive', 'latest', 'most-liked', 'most-commented', 'most-collected']).optional(),
  publishTime: z.enum(['anytime', 'day', 'week', 'half-year']).optional(),
  withReplies: z.boolean().optional(),
}).strict()
export type ResearchInput = z.infer<typeof researchInputSchema>
export const researchCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('status') }),
  z.object({ method: z.literal('prepare'), source: z.enum(connectedResearchSources).optional() }),
  z.object({ method: z.literal('updateService') }),
  z.object({ method: z.literal('bind'), profileId: z.string().min(1).max(200), source: z.enum(connectedResearchSources).default('xiaohongshu') }),
  z.object({ method: z.literal('disconnect'), source: z.enum(connectedResearchSources).default('xiaohongshu') }),
  z.object({ method: z.literal('login'), source: z.enum(connectedResearchSources).default('xiaohongshu') }),
  z.object({ method: z.literal('openReference'), refId: z.string().uuid() }),
])
export type ResearchCommand = z.infer<typeof researchCommandSchema>
export type ResearchCommandInput = z.input<typeof researchCommandSchema>
export type DesktopResearch = {
  status(): Promise<ResearchStatus>
  prepare(source?: ConnectedResearchSource): Promise<ResearchStatus>
  updateService(): Promise<ResearchStatus>
  bind(profileId: string, source?: ConnectedResearchSource): Promise<ResearchStatus>
  disconnect(source?: ConnectedResearchSource): Promise<ResearchStatus>
  login(source?: ConnectedResearchSource): Promise<ResearchStatus>
  openReference(refId: string): Promise<ResearchStatus>
  openBrowser(page: 'login' | 'extension', source?: ConnectedResearchSource): Promise<void>
}
