import { createServer } from 'node:http'
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

const backendURL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8088'
const listenPort = Number(process.env.AGENT_PORT ?? '8787')
const datePattern = /^\d{4}-\d{2}-\d{2}$/

type Event = { type: string; [key: string]: unknown }
type Emit = (event: Event) => void

async function callGoTool(name: string, scenarioID: string, input: Record<string, unknown>, emit: Emit) {
  const shownInput = { ...input }
  emit({ type: 'tool_start', tool: name, input: shownInput })
  try {
    const response = await fetch(`${backendURL}/internal/tools/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, scenario_id: scenarioID }),
      signal: AbortSignal.timeout(10_000),
    })
    const result = await response.json()
    emit({ type: 'tool_result', tool: name, input: shownInput, result, ok: response.ok })
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      ...(response.ok ? {} : { isError: true }),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '工具不可用'
    emit({ type: 'tool_result', tool: name, input: shownInput, result: { error: message }, ok: false })
    return { content: [{ type: 'text' as const, text: `工具失败：${message}` }], isError: true }
  }
}

function buildTools(scenarioID: string, emit: Emit) {
  const range = {
    product: z.string().describe('商品名称，例如冰拿铁'),
    start_date: z.string().regex(datePattern).describe('YYYY-MM-DD'),
    end_date: z.string().regex(datePattern).describe('YYYY-MM-DD'),
  }
  const make = (name: string, description: string) =>
    tool(name, description, range, async (input) => callGoTool(name, scenarioID, input, emit))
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
      }, async (input) => callGoTool('compare_periods', scenarioID, input, emit)),
    ],
  })
}

const systemPrompt = `你是小店经营诊断助手，服务一家杭州咖啡店。本演示的所有经营、天气和事件数据均为模拟数据。
今天是 2026-11-27。可分析的完整当前周期为 2026-11-20 至 2026-11-26，对比周期为 2026-11-13 至 2026-11-19。
如果用户没有说具体商品或无法判断分析对象，先简短追问。默认商品只能在用户明确提到时使用，不要擅自选商品。
需要分析销量下降时，先调用 compare_periods 和 query_sales，再按证据调用 query_promotion、query_inventory、query_context。工具结果是唯一数字来源；工具失败或数据不足要明说。
结论用「事实 / 可能原因及证据 / 其他解释或未知 / 建议动作及复盘指标」结构。原因只用高、中、低等级，不编造概率，不把时间重合说成确定因果。不要把模拟天气或事件称为真实新闻。不能自动改价或执行促销。回答简洁、适合店主阅读。`

const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/run') {
    res.writeHead(404).end('Not found')
    return
  }
  let raw = ''
  for await (const chunk of req) {
    raw += chunk.toString()
    if (raw.length > 16_384) { res.writeHead(413).end('Request too large'); return }
  }
  let input: { scenario_id?: string; message?: string }
  try { input = JSON.parse(raw) } catch { res.writeHead(400).end('Invalid JSON'); return }
  if (!input.scenario_id || !input.message?.trim()) { res.writeHead(400).end('Missing scenario or message'); return }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  const emit: Emit = (event) => { if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`) }
  const mcp = buildTools(input.scenario_id, emit)
  let textSeen = false
  try {
    const permittedTools = [
      'mcp__shop__compare_periods', 'mcp__shop__query_sales',
      'mcp__shop__query_promotion', 'mcp__shop__query_inventory', 'mcp__shop__query_context',
    ]
    const stream = query({
      prompt: input.message,
      options: {
        systemPrompt,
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
      if (message.type === 'stream_event') {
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
        if (message.subtype !== 'success') emit({ type: 'error', message: `Agent 执行未完成：${message.subtype}` })
      }
    }
    emit({ type: 'done' })
  } catch (error) {
    emit({ type: 'error', message: error instanceof Error ? error.message : 'Agent 执行失败' })
  } finally {
    res.end()
  }
})

server.listen(listenPort, '127.0.0.1', () => {
  console.log(`shop agent listening on 127.0.0.1:${listenPort}`)
})
