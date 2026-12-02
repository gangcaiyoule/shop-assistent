import { z } from 'zod'
import type { ResearchInput, ResearchState, ConnectedResearchSource } from './research-contract.js'
import { sourceLabels } from './research-sources.js'

export type ChannelRecovery = {
  id: string
  source: ConnectedResearchSource
  state: ResearchState | 'skipped'
  message: string
  request: ResearchInput
  submitted?: boolean
  responseId?: string
}
export const channelResponseSchema = z.object({
  conversationId: z.uuid(), cardId: z.uuid(), runId: z.uuid(), responseId: z.uuid(),
  mode: z.enum(['steer', 'followup']), choice: z.enum(['check', 'skip', 'note']), note: z.string().trim().max(300).default(''),
}).strict()
export type ChannelResponse = z.infer<typeof channelResponseSchema>

export function channelResponseText(card: ChannelRecovery, choice: ChannelResponse['choice'], note: string) {
  const label = sourceLabels[card.source]
  const status = choice === 'skip' ? `用户选择本次跳过${label}，不要再查询该渠道。`
    : choice === 'note' ? `用户补充了${label}渠道的情况。`
    : `用户请求检查${label}后继续。程序检查结果：${card.message}`
  const action = { sources: '查看渠道状态', search: '搜索', read: '读取资料', comments: '读取评论', subtitle: '读取字幕' }[card.request.action]
  return [status, choice === 'skip' ? '继续处理原任务中其他已允许的部分。' : `原待补查项：${label}${action}${card.request.query ? `，关键词：${card.request.query}` : ''}。`,
    choice !== 'skip' && card.request.target && card.request.target.length <= 180 ? `原资料链接或引用：${card.request.target}` : '',
    note ? `用户补充：${note}` : '',
    '继续原任务，保留原来源范围和联网设置。只允许该渠道时不可用其他来源替代；登录未确认不等于没有资料，不反复重试。引用已失效时先重新搜索。',
  ].filter(Boolean).join('\n')
}
