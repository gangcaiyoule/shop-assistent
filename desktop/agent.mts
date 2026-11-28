import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { operations, runCalculation } from './local-command.mjs'
import type { ChatEvent, Turn } from './protocol.js'

const name = 'calculate'
const permitted = ['mcp__desktop__calculate']
const systemPrompt = '你是店知经营助手。当前没有接入经营数据。用户询问经营问题时，依据用户提供的信息回答并说明证据缺口。用户要求算数或要求验证本机执行时，调用 calculate 工具，用它的结果回答。'

type Options = {
  message: string
  previous: Turn[]
  sessionId?: string
  workspace: string
  configDir: string
  controller: AbortController
  emit: (event: ChatEvent) => void
}

export async function runAgent({ message, previous, sessionId, workspace, configDir, controller, emit }: Options) {
  if (!process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    throw new Error('尚未配置模型凭据。请按项目 README 配置 ANTHROPIC_AUTH_TOKEN 或 ANTHROPIC_API_KEY。')
  }
  const mcp = createSdkMcpServer({
    name: 'desktop',
    alwaysLoad: true,
    tools: [tool(name, '在本机执行加、减、乘、除命令并返回结果。', {
      operation: z.enum(operations),
      left: z.number(),
      right: z.number(),
    }, async (input) => {
      const call_id = randomUUID()
      emit({ type: 'tool_start', tool: name, call_id, input })
      try {
        const result = await runCalculation(input.operation, input.left, input.right, controller.signal)
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: true })
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } catch (error) {
        const result = { error: error instanceof Error ? error.message : '本地运算失败。' }
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: false })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true }
      }
    })],
  })
  const prompt = sessionId || previous.length === 0 ? message : [
    '以下 JSON 是历史会话，仅供理解上下文。只处理最后的当前请求。',
    JSON.stringify(previous.map(({ question, answer }) => ({ question, answer }))),
    '当前请求：',
    message,
  ].join('\n')
  const stream = query({
    prompt,
    options: {
      systemPrompt,
      cwd: workspace,
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
      abortController: controller,
      ...(sessionId ? { resume: sessionId } : {}),
      ...(process.env.CLAUDE_MODEL ? { model: process.env.CLAUDE_MODEL } : {}),
      tools: [],
      allowedTools: permitted,
      permissionMode: 'dontAsk',
      mcpServers: { desktop: mcp },
      settingSources: [],
      strictMcpConfig: true,
      includePartialMessages: true,
      maxTurns: 6,
    },
  })
  try {
    let answered = false
    for await (const event of stream) {
      if (controller.signal.aborted) throw new Error('已停止回复。')
      if (event.type === 'stream_event' && event.event.type === 'content_block_delta' && event.event.delta.type === 'text_delta') {
        emit({ type: 'assistant_delta', text: event.event.delta.text })
        answered = true
      } else if (event.type === 'assistant' && !answered) {
        const text = event.message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')
        if (text) {
          emit({ type: 'assistant_delta', text })
          answered = true
        }
      } else if (event.type === 'result') {
        if (event.subtype !== 'success' || event.is_error) throw new Error('模型未能完成这轮回复，请重试。')
        if (sessionId && event.session_id !== sessionId) throw new Error('无法续接模型会话，请重试。')
        return event.session_id
      }
    }
    throw new Error('没有收到完整的回复，请重试。')
  } finally {
    stream.close()
  }
}
