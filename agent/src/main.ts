import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { composeConversationPrompt, createBrokerSessionStore } from './session-store.js'

const backendURL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8088'
const listenPort = Number(process.env.AGENT_PORT ?? '8787')
const datePattern = /^\d{4}-\d{2}-\d{2}$/

type Event = { type: string; [key: string]: unknown }
type Emit = (event: Event) => void

async function callGoTool(name: string, scenarioID: string, input: Record<string, unknown>, emit: Emit, signal: AbortSignal) {
  const shownInput = { ...input }
  const callID = randomUUID()
  emit({ type: 'tool_start', tool: name, call_id: callID, input: shownInput })
  try {
    const response = await fetch(`${backendURL}/internal/tools/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, scenario_id: scenarioID }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })
    const result = await response.json()
    emit({ type: 'tool_result', tool: name, call_id: callID, input: shownInput, result, ok: response.ok })
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      ...(response.ok ? {} : { isError: true }),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '工具不可用'
    emit({ type: 'tool_result', tool: name, call_id: callID, input: shownInput, result: { error: message }, ok: false })
    return { content: [{ type: 'text' as const, text: `工具失败：${message}` }], isError: true }
  }
}

function buildTools(scenarioID: string, emit: Emit, signal: AbortSignal) {
  const range = {
    product: z.string().describe('商品名称，例如冰拿铁'),
    start_date: z.string().regex(datePattern).describe('YYYY-MM-DD'),
    end_date: z.string().regex(datePattern).describe('YYYY-MM-DD'),
  }
  const make = (name: string, description: string) =>
    tool(name, description, range, async (input) => callGoTool(name, scenarioID, input, emit, signal))
  return createSdkMcpServer({
    name: 'shop',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      make('query_sales', '查询指定商品在日期范围内按日和时段的真实模拟销量、订单和营业额。'),
      make('query_promotion', '查询指定商品的促销状态、折扣和结束时间。'),
      make('query_inventory', '查询指定商品按日的缺货时长；无记录不能推断库存充足。'),
      make('query_context', '查询门店城市同期的模拟天气和本地事件，返回的来源类型必须如实说明。'),
      tool('compare_periods', '对比两个完整七日周期的商品销量，由程序计算变化率。', {
        product: z.string(),
        baseline_start: z.string().regex(datePattern),
        baseline_end: z.string().regex(datePattern),
        current_start: z.string().regex(datePattern),
        current_end: z.string().regex(datePattern),
      }, async (input) => callGoTool('compare_periods', scenarioID, input, emit, signal)),
    ],
  })
}

const systemPrompt = `你是小店经营诊断助手，服务一家杭州咖啡店。本演示的所有经营、天气和事件数据均为模拟数据。
今天是 2026-11-27。可分析的完整当前周期为 2026-11-20 至 2026-11-26，对比周期为 2026-11-13 至 2026-11-19。
先结合本次对话识别商品和时间。如果用户刚回答了澄清问题，结合之前的问题继续诊断。如果当前对话仍无法确定商品，先简短追问，不要擅自选商品。
需要分析销量下降时，先调用 compare_periods 和 query_sales，再按证据调用 query_promotion、query_inventory、query_context。工具结果是唯一数字来源；工具失败或数据不足要明说。
用户补充记录或要求重新判断时，沿用上轮的商品和对比周期，重新查询可能变化的数据，并说明我们先前的判断是否有变化。
结论用「事实 / 可能原因及证据 / 其他解释或未知 / 建议动作及复盘指标」结构。原因只用高、中、低等级，不编造概率，不把时间重合说成确定因果。不要把模拟天气或事件称为真实新闻。不能自动改价或执行促销。回答简洁、适合店主阅读。`

const runInput = z.object({
  conversation_id: z.string().min(1),
  run_id: z.string().min(20),
  scenario_id: z.string().min(1),
  message: z.string().trim().min(1),
  provider_session_id: z.uuid().optional(),
  pending_messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string() })).max(24).default([]),
})

const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/run') {
    res.writeHead(404).end('Not found')
    return
  }
  const chunks: Buffer[] = []
  let size = 0
  let raw: unknown
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > 128 * 1024) { res.writeHead(413).end('Request too large'); return }
      chunks.push(chunk)
    }
    raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    if (!res.destroyed) res.writeHead(400).end('Invalid run request')
    return
  }
  const parsed = runInput.safeParse(raw)
  if (!parsed.success) { res.writeHead(400).end('Invalid run request'); return }
  const input = parsed.data

  const controller = new AbortController()
  res.on('close', () => { if (!res.writableFinished) controller.abort() })
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  res.flushHeaders()
  const emit: Emit = (event) => { if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`) }
  const mcp = buildTools(input.scenario_id, emit, controller.signal)
  let textSeen = false
  let sessionID: string | undefined
  let completedSession: string | undefined
  let mirrorFailed = false
  let resultSeen = false
  try {
    const permittedTools = [
      'mcp__shop__compare_periods', 'mcp__shop__query_sales',
      'mcp__shop__query_promotion', 'mcp__shop__query_inventory', 'mcp__shop__query_context',
    ]
    const stream = query({
      prompt: composeConversationPrompt(input.message, input.pending_messages),
      options: {
        systemPrompt,
        abortController: controller,
        ...(input.provider_session_id ? { resume: input.provider_session_id } : {}),
        sessionStore: createBrokerSessionStore(backendURL, input, controller.signal),
        sessionStoreFlush: 'batched',
        loadTimeoutMs: 8_000,
        tools: permittedTools,
        allowedTools: permittedTools,
        permissionMode: 'dontAsk',
        mcpServers: { shop: mcp },
        settingSources: [],
        strictMcpConfig: true,
        includePartialMessages: true,
        maxTurns: 10,
        ...(process.env.CLAUDE_MODEL ? { model: process.env.CLAUDE_MODEL } : {}),
      },
    })
    for await (const message of stream) {
      if (message.type === 'system' && message.subtype === 'mirror_error') {
        mirrorFailed = true
        console.warn('Claude session transcript could not be mirrored to PostgreSQL')
      } else if (message.type === 'system' && message.subtype === 'init') {
        if (input.provider_session_id && message.session_id !== input.provider_session_id) {
          throw new Error('无法续接上一轮对话，请重新发起分析')
        }
        sessionID = message.session_id
      } else if (message.type === 'stream_event') {
        const event = message.event
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          emit({ type: 'assistant_delta', text: event.delta.text })
          textSeen = true
        }
      } else if (message.type === 'assistant' && !textSeen) {
        for (const block of message.message.content) {
          if (block.type === 'text') { emit({ type: 'assistant_delta', text: block.text }); textSeen = true }
        }
      } else if (message.type === 'result') {
        resultSeen = true
        if (message.subtype !== 'success' || message.is_error) {
          emit({ type: 'error', message: `Agent 执行未完成：${message.subtype}` })
        } else if (sessionID === message.session_id) {
          completedSession = sessionID
        }
      }
    }
    if (!resultSeen) throw new Error('Agent 未返回分析结果，请重试')
  } catch (error) {
    completedSession = undefined
    emit({ type: 'error', message: error instanceof Error ? error.message : 'Agent 执行失败' })
    controller.abort()
  } finally {
    emit({ type: 'done', provider_session_id: mirrorFailed ? undefined : completedSession })
    res.end()
  }
})

server.listen(listenPort, '127.0.0.1', () => {
  console.log(`shop agent listening on 127.0.0.1:${listenPort}`)
})
