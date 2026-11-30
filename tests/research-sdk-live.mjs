import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAgent } from '../desktop-dist/agent.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'

if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.log('SKIP: model credentials not configured')
  process.exit(0)
}
const profile = await mkdtemp(join(tmpdir(), 'shop-research-sdk-'))
const workspace = join(profile, 'workspace')
const configDir = join(profile, 'agent')
await Promise.all([mkdir(workspace), mkdir(configDir)])
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(new Error('SDK research verification timed out')), 90_000)
const events = []
try {
  await runAgent({ workspace, configDir, controller, previous: [], webEnabled: false,
    research: createResearchService(profile),
    message: '这是一项工具接入验收。只调用一次 research，action 设为 sources，不要调用 Bash 或任何其他工具，不要访问平台。根据工具结果用一句话说明当前实际实现了哪个调研渠道。必须实际调用 research，不能仅凭提示词回答。',
    emit: (event) => events.push(event),
  })
  const starts = events.filter((event) => event.type === 'tool_start')
  assert.equal(starts.length, 1, 'the model must call only the unified research tool')
  assert.equal(starts[0].tool, 'research')
  const result = events.find((event) => event.type === 'tool_result' && event.tool === 'research')
  assert.equal(result.ok, true)
  assert.equal(result.result.channels.length, 5)
  assert.equal(result.result.channels.find((entry) => entry.source === 'xiaohongshu').implemented, true)
  assert.equal(result.result.channels.find((entry) => entry.source === 'jd').implemented, true)
  assert.equal(result.result.channels.find((entry) => entry.source === 'suning').implemented, true)
  console.log('PASS real model -> desktop MCP research -> local source capabilities -> tool events -> final answer; no platform requests')
} catch {
  console.error('FAIL SDK research integration; inspect the local model configuration or tool integration.')
  process.exitCode = 1
} finally { clearTimeout(timer) }
