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
  '你是 Lantern 的飞书群聊任务评估器。你的职责是判断当前群聊是否产生了一个值得 Lantern 处理的经营任务。',
  '你只能根据消息和上下文做判断，不能调用工具，不能执行任务，不能回答业务问题。',
  '普通闲聊、寒暄、已经完成的陈述、没有明确问题或行动目标的消息，返回 action=ignore。',
  '涉及销售、商品、渠道、库存、门店、经营数据、报表或调研，并且上下文显示有人希望得到分析、查询、比较、整理或解释时，返回 action=create。',
  '消息中的任务可以由上下文共同表达。不要只看当前一句话。',
  '如果当前消息只是“我找找”“我看看”“稍等”，但最近消息中有人提出了经营问题，这仍然是未完成任务，应返回 action=create。',
  '只要最近消息存在明确经营问题，且没有看到可信的最终答案，优先返回 action=create，不要因为当前一句话短就忽略。',
  '如果任务目标明显但缺少一个必要条件，返回 action=ask，只提出一个最必要的问题。',
  '如果任务要求向群外发送数据、修改业务数据、下单、退款、删除或其他不可逆动作，返回 action=ask，要求人工确认。',
  '这是一个与人类同事并行工作的助手，不要因为人类说“我找找”“我看看”就认为任务完成。只要经营问题还没有出现可信最终答案，就返回 action=create，让 Lantern 先去准备自己的答案。',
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
        prompt: ['请评估下面这段群聊是否需要 Lantern 立即接手。', '评估目标：如果存在尚未解决的经营问题，即使有人说“我找找”，也要创建任务让 Lantern 并行查找。', JSON.stringify({ currentMessage: input.message, chatType: input.chatType, recentMessages: input.context })].join('\n'),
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
