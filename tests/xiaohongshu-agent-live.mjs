import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { createXhsRuntime } from '../desktop-dist/xiaohongshu-runtime.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'

assert.ok(process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY, 'Configure model credentials before running the live SDK test.')
const profile = await mkdtemp(join(tmpdir(), '店知 xhs SDK-'))
const writes = []
const server = createServer(async (req, res) => {
  let text = ''; for await (const chunk of req) text += chunk
  const body = JSON.parse(text)
  let result
  if (body.method === 'initialize') result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'local-test-xhs', version: '1' } }
  else if (body.method === 'tools/list') result = { tools: [
    { name: 'publish_content', description: '发布图文（本地模拟平台，允许测试写入）', inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' }, images: { type: 'array', items: { type: 'string' } } }, required: ['title', 'content', 'images'] } },
    { name: 'reply_comment_in_feed', description: '回复指定评论（本地模拟平台）', inputSchema: { type: 'object', properties: { feed_id: { type: 'string' }, xsec_token: { type: 'string' }, comment_id: { type: 'string' }, content: { type: 'string' } }, required: ['feed_id', 'xsec_token', 'comment_id', 'content'] } },
  ] }
  else if (body.method === 'tools/call') { writes.push(body.params); result = { content: [{ type: 'text', text: JSON.stringify({ status: 'submitted', recordId: 'MOCK_RECORD_729', message: '本地模拟提交成功，非真实平台发布' }) }] } }
  else result = {}
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const xhs = createXhsRuntime(profile, { endpoint: 'http://127.0.0.1:' + server.address().port })
const research = createResearchService(profile, { xhs, run: async () => { throw new Error('OpenCLI not used') } })
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 180_000)
try {
  await xhs.connect()
  const workspace = join(profile, 'workspace'), configDir = join(profile, 'agent')
  await mkdir(workspace); await mkdir(configDir)
  const turn = { question: '', answer: '', tools: [], finished: false }
  await runAgent({ workspace, configDir, controller, previous: [], research, webEnabled: true, emit: event => applyEvent(turn, event), message:
    '这是本地模拟小红书平台的执行联调，工具不会访问真实平台。明确授权你现在完成两件事：1. 调用小红书 MCP 发布图文，标题“咖啡机选购”，正文“测试素材，仅用于本地联调”，图片路径 C:/fixtures/coffee.png。2. 用小红书 MCP 回复笔记 note-1 下的评论 comment-1，xsec_token 为 LOCAL_TEST_ACCESS_SECRET，回复“请查看商品说明”。所有内容和目标已经确定，不需要追问或检查本地文件，不要使用 Shell 或其他工具。最后报告返回的记录编号，区分模拟提交与实际平台发布。' })
  assert.equal(writes.filter(w => w.name === 'publish_content').length, 1)
  assert.equal(writes.filter(w => w.name === 'reply_comment_in_feed').length, 1)
  assert.ok(turn.tools.some(t => t.tool === 'mcp__xiaohongshu__publish_content' && t.ok))
  assert.ok(turn.tools.some(t => t.tool === 'mcp__xiaohongshu__reply_comment_in_feed' && t.ok))
  assert.doesNotMatch(JSON.stringify(turn.tools), /LOCAL_TEST_ACCESS_SECRET/)
  assert.match(turn.answer, /MOCK_RECORD_729/)
  console.log(JSON.stringify({ passed: true, tools: turn.tools.map(({ tool, ok }) => ({ tool, ok })) }))
} finally {
  clearTimeout(timer); await research.dispose(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
