import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { prepareShell } from '../desktop-dist/shell-environment.mjs'
import { createSdkProcessOwner } from '../desktop-dist/sdk-process.mjs'

// Opt in with model credentials in the test process; never copy .env into test workspaces.
const hasCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
async function probe(t, url, essentialTrafficOnly) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-web-live-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
  const workspace = join(profile, 'workspace')
  const configDir = join(profile, 'agent-profile')
  await mkdir(workspace, { recursive: true })
  await mkdir(configDir, { recursive: true })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Web probe timed out')), 120_000)
  const previousTrafficFlag = process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  if (essentialTrafficOnly) process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  else delete process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  const turn = { question: '', answer: '', tools: [], finished: false }
  let failure
  try {
    await runAgent({ workspace, configDir, controller, previous: [], webEnabled: true,
      message: `这是原生网页工具联调。请只调用一次 WebFetch，url=${url}，prompt="概述此页标题和主要内容"。不要使用Bash、WebSearch或其它工具。无论WebFetch成功或失败，都停止调用工具，最后用一句话报告真实结果。`,
      emit: (event) => applyEvent(turn, event),
    })
  } catch (error) { failure = error instanceof Error ? error.message : String(error) }
  finally {
    clearTimeout(timer)
    if (previousTrafficFlag === undefined) delete process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
    else process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = previousTrafficFlag
  }
  const fetch = turn.tools.find((call) => call.tool === 'WebFetch')
  t.diagnostic(JSON.stringify({ url, essentialTrafficOnly, auxiliaryModelConfigured: Boolean(process.env.ANTHROPIC_SMALL_FAST_MODEL), called: Boolean(fetch), ok: fetch?.ok,
    result: fetch ? JSON.stringify(fetch.result).slice(0, 1800) : undefined, failure, answer: turn.answer.slice(0, 600) }))
  assert.ok(fetch, 'Expected a real native WebFetch call')
  assert.notEqual(fetch.result, undefined, 'WebFetch must complete with a real result or explicit failure')
  assert.equal(turn.tools.some((call) => call.tool === 'Bash'), false, 'Native preflight must not be bypassed by shell')
}

for (const [url, essentialTrafficOnly] of [
  ['https://example.com', true],
  ['https://ui.shadcn.com/docs/components/radix/button.md', true],
  ['https://code.claude.com/docs/en/tools-reference.md', true],
  ['https://example.com', false],
]) test(`native WebFetch ${url}, essential traffic flag ${essentialTrafficOnly}`, { skip: !hasCredentials, timeout: 150_000 }, (t) => probe(t, url, essentialTrafficOnly))

test('native WebFetch debug reports preflight HTTP failure without exposing headers or credentials', { skip: !hasCredentials, timeout: 150_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'shop-web-debug-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
  const workspace = join(profile, 'workspace')
  await mkdir(workspace)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  const processes = createSdkProcessOwner(controller.signal)
  const debugFile = join(profile, 'debug.log')
  const stream = query({ prompt: '请只调用一次 WebFetch，URL https://example.com，prompt为“页面标题”。无论成功或失败都不要重试，随后只说完成。', options: {
    cwd: workspace, env: { ...await prepareShell(workspace), CLAUDE_CONFIG_DIR: join(profile, 'config') },
    abortController: controller, spawnClaudeCodeProcess: processes.spawn, debugFile,
    ...(process.env.CLAUDE_MODEL ? { model: process.env.CLAUDE_MODEL } : {}), tools: ['WebFetch'], allowedTools: ['WebFetch'], permissionMode: 'dontAsk', settingSources: [], maxTurns: 3,
  } })
  try { for await (const _event of stream) { /* Only the bounded diagnostic line is emitted below. */ } }
  finally { clearTimeout(timer); processes.dispose(); stream.close() }
  const diagnostics = (await readFile(debugFile, 'utf8')).split(/\r?\n/).filter((line) => line.includes('Domain blocklist check failed for example.com')).map((line) => line.slice(0, 500))
  t.diagnostic(JSON.stringify({ preflightDiagnostics: diagnostics }))
})
