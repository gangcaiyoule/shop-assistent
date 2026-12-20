import { query } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { createSdkProcessOwner } from '../sdk-process.mjs'

export type FeishuTaskDecision =
  | { action: 'ignore'; reason: string }
  | { action: 'ask'; question: string }
  | { action: 'create'; goal: string; category: FeishuTaskCategory; confidence: number }

export type FeishuTaskCategory = 'sales' | 'product' | 'channel' | 'inventory' | 'operation'
export type FeishuEvaluationInput = { message: string; chatType: string; context: string[] }

const decisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ignore'), reason: z.string().max(300), confidence: z.number().min(0).max(1).optional() }).strict(),
  z.object({ action: z.literal('ask'), question: z.string().min(1).max(500), confidence: z.number().min(0).max(1).optional() }).strict(),
  z.object({ action: z.literal('create'), goal: z.string().min(1).max(1000), category: z.enum(['sales', 'product', 'channel', 'inventory', 'operation']), confidence: z.number().min(0).max(1), reason: z.string().max(300).optional() }).strict(),
])

const systemPrompt = [
  '你是 Lantern 的飞书群聊任务评估器。只判断当前消息是否需要 Lantern 介入，不调用工具，不执行任务，不回答业务问题。',
  '',
  '可选 action：',
  'ignore：当前消息不需要 Lantern 执行任务。包括闲聊、寒暄、已完成陈述、没有明确目标的消息，以及人类协作过程中的“我找找”“我看看”“我查一下”“稍等”“马上发你”等状态回复。',
  'ask：存在明确任务，但缺少一个必要条件。只提出一个最必要的问题。',
  'create：当前消息或上下文表达了一个尚未解决的经营问题，且需要 Lantern 进行查询、分析、比较、整理、调研或解释。',
  '',
  '判断规则：',
  '1. 任务可以由当前消息和近期上下文共同表达，不要只看当前一句话。',
  '2. 人类表示自己正在查找、准备数据或稍后回复时，返回 ignore，不要重复创建任务。',
  '3. 当前消息只是对已有任务的协作进度说明时，返回 ignore。',
  '4. 只有出现明确且尚未解决的经营目标时，返回 create。',
  '5. 任务目标明确但缺少必要条件时，返回 ask。',
  '6. 已经存在可信最终答案时，返回 ignore。',
  '只返回符合 JSON Schema 的结构化结果。',
].join('\n')

export function createPromptEvaluator(options: { workspace: string; configDir: string; env: NodeJS.ProcessEnv; logger?: (message: string, error?: unknown) => void }) {
  return async (input: FeishuEvaluationInput): Promise<FeishuTaskDecision> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20_000)
    const processes = createSdkProcessOwner(controller.signal)
    let stream: ReturnType<typeof query> | undefined
    try {
      stream = query({
        prompt: ['请评估下面这段群聊是否需要 Lantern 立即接手。', '评估目标：只在当前消息或上下文表达了尚未解决的经营目标时创建任务。人类说“我找找”“我看看”“我查一下”“稍等”时，视为协作进度，返回 ignore。', JSON.stringify({ currentMessage: input.message, chatType: input.chatType, recentMessages: input.context })].join('\n'),
        options: {
          cwd: options.workspace, env: { ...options.env, CLAUDE_CONFIG_DIR: options.configDir },
          systemPrompt, tools: [], allowedTools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [],
          permissionMode: 'dontAsk', maxTurns: 1, persistSession: false, abortController: controller, spawnClaudeCodeProcess: processes.spawn,
          ...(process.env.CLAUDE_MODEL ? { model: process.env.CLAUDE_MODEL } : {}),
          outputFormat: { type: 'json_schema', schema: {
            type: 'object', properties: {
              action: { type: 'string', enum: ['ignore', 'ask', 'create'] },
              reason: { type: 'string' }, question: { type: 'string' }, goal: { type: 'string' },
              category: { type: 'string', enum: ['sales', 'product', 'channel', 'inventory', 'operation'] }, confidence: { type: 'number' },
            }, required: ['action'], additionalProperties: false,
          } },
        },
      })
      for await (const event of stream) {
        if (event.type !== 'result') continue
        if (event.subtype !== 'success' || event.is_error) break
        const parsed = decisionSchema.safeParse(event.structured_output)
        if (parsed.success) return parsed.data
        options.logger?.('飞书任务评估返回了无效结构化结果', event.structured_output)
        break
      }
    } catch (error) {
      options.logger?.('飞书任务评估调用失败', error)
      // A failed evaluator must not make the bot speak in an unrequested group conversation.
    } finally {
      clearTimeout(timeout)
      controller.abort()
      stream?.close()
      processes.dispose()
    }
    return { action: 'ignore', reason: '任务评估未完成' }
  }
}
