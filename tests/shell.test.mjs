import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSdkEventHandler } from '../desktop-dist/sdk-events.mjs'
import { findGitBash, prepareShell } from '../desktop-dist/shell-environment.mjs'
import { spawnSync } from 'node:child_process'
import { applyEvent } from '../desktop-dist/protocol.js'

const assistant = (id, content, uuid = crypto.randomUUID()) => ({ type: 'assistant', uuid, parent_tool_use_id: null, message: { id, content } })
const user = (id, result, failed = false) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: failed }] } })
const stream = (event) => ({ type: 'stream_event', parent_tool_use_id: null, event })

test('only confirmed SDK end_turn marks the answer final, including non-streaming responses', () => {
  const turn = { question: '', answer: '', tools: [], finished: false }
  const receive = createSdkEventHandler((event) => applyEvent(turn, event))
  receive(assistant('progress', [{ type: 'text', text: '继续读取评论。' }]))
  receive(stream({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }))
  assert.equal(turn.parts[0].final, undefined)
  receive(assistant('progress', [{ type: 'tool_use', id: 'lookup', name: 'Read', input: {} }]))
  receive(user('lookup', 'evidence'))
  receive(assistant('answer', [{ type: 'text', text: '证据支持以下结论。' }]))
  receive(stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }))
  assert.equal(turn.parts.at(-1).final, true)
  assert.equal(turn.parts[0].final, undefined)
  const saved = JSON.parse(JSON.stringify(turn))
  assert.equal(saved.parts.at(-1).final, true)

  const fallback = { question: '', answer: '', tools: [], finished: false }
  createSdkEventHandler((event) => applyEvent(fallback, event))({
    ...assistant('complete', [{ type: 'text', text: '完成' }]),
    message: { id: 'complete', content: [{ type: 'text', text: '完成' }], stop_reason: 'end_turn' },
  })
  assert.equal(fallback.parts[0].final, true)
})

test('SDK text, shell, failure, retry and final answer preserve order without duplicate streamed text', () => {
  const turn = { question: '', answer: '', tools: [], finished: false }
  const receive = createSdkEventHandler((event) => applyEvent(turn, event))
  receive(stream({ type: 'message_start', message: { id: 'first' } }))
  receive(stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: '先检查文件。' } }))
  receive(assistant('first', [{ type: 'text', text: '先检查文件。' }]))
  const call = assistant('first', [{ type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'exit 7' } }])
  receive(call)
  receive(call)
  receive({ type: 'tool_progress', tool_use_id: 'bash-1', elapsed_time_seconds: 5, parent_tool_use_id: null })
  receive(user('bash-1', 'Exit code 7', true))
  receive(user('bash-1', 'duplicate'))
  receive(assistant('retry', [{ type: 'tool_use', id: 'bash-2', name: 'Bash', input: { command: 'printf fixed' } }]))
  receive({ ...user('bash-2', 'fixed'), tool_use_result: { stdout: 'fixed', stderr: '', interrupted: false } })
  receive(assistant('final', [{ type: 'text', text: '已修正并完成。' }]))
  assert.equal(turn.answer, '先检查文件。\n\n已修正并完成。')
  assert.deepEqual(turn.parts.map((part) => part.type === 'text' ? part.text : part.call_id), ['先检查文件。', 'bash-1', 'bash-2', '\n\n已修正并完成。'])
  assert.equal(turn.tools.length, 2)
  assert.equal(turn.tools[0].ok, false)
  assert.equal(turn.tools[0].elapsedSeconds, 5)
  assert.equal(turn.tools[1].result.stdout, 'fixed')
  assert.equal(turn.tools[1].ok, true)
})

test('completed text blocks sharing message ID all survive, with and without partial events', () => {
  const output = []
  const receive = createSdkEventHandler((event) => output.push(event))
  receive(stream({ type: 'message_start', message: { id: 'a' } }))
  receive(stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: '一' } }))
  receive(assistant('a', [{ type: 'text', text: '一' }]))
  receive(stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: '二' } }))
  receive(assistant('a', [{ type: 'text', text: '二' }]))
  receive(assistant('b', [{ type: 'text', text: '最终回复' }]))
  assert.equal(output.map((event) => event.text).join(''), '一二\n\n最终回复')
})

test('MCP callbacks, resumed history and child messages are not duplicated', () => {
  const events = []
  const receive = createSdkEventHandler((event) => events.push(event))
  receive(assistant('mcp', [{ type: 'tool_use', id: 'mcp-1', name: 'mcp__desktop__query_table', input: {} }]))
  receive(user('mcp-1', 'done'))
  receive(user('old-session-call', 'old result'))
  receive({ ...assistant('child', [{ type: 'text', text: 'hidden' }]), parent_tool_use_id: 'parent' })
  assert.deepEqual(events, [])
})

test('multi-tool result batches are matched by tool ID, and oversized output is bounded', () => {
  const turn = { question: '', answer: '', tools: [], finished: false }
  const receive = createSdkEventHandler((event) => applyEvent(turn, event))
  receive(assistant('a', ['a', 'b'].map((id) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: id } }))))
  receive({ type: 'user', parent_tool_use_id: null, tool_use_result: { wrong: 'batch' }, message: { content: [
    { type: 'tool_result', tool_use_id: 'b', content: 'b-data' },
    { type: 'tool_result', tool_use_id: 'a', content: 'x'.repeat(100_000) },
  ] } })
  assert.equal(turn.tools[1].result, 'b-data')
  assert.ok(turn.tools[0].result.length < 65_000)
  assert.match(turn.tools[0].result, /截断/)
})

test('Git Bash override accepts a real executable and rejects missing paths and directories', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'shop-shell-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'bash.exe')
  await writeFile(path, '', { mode: 0o755 })
  assert.equal(await findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: path }), path)
  await assert.rejects(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: folder }), /路径/)
  await assert.rejects(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: join(folder, 'missing.exe') }), /路径/)
})

test('SDK image results omit pixels from UI history without mutating model content or ordinary data', () => {
  const turn = { question: '', answer: '', tools: [], finished: false }
  const receive = createSdkEventHandler((event) => applyEvent(turn, event))
  const pixels = 'A'.repeat(2048)
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixels } }, { type: 'text', data: pixels }]
  receive(assistant('read', [{ type: 'tool_use', id: 'image-read', name: 'Read', input: { file_path: 'result.png' } }]))
  receive(user('image-read', content))
  assert.match(turn.tools[0].result[0].source.data, /show_image/)
  assert.equal(turn.tools[0].result[1].data, pixels)
  assert.equal(content[0].source.data, pixels)
  receive(assistant('read2', [{ type: 'tool_use', id: 'read2', name: 'Read', input: { file_path: 'result2.png' } }]))
  const file = { type: 'image', base64: pixels, originalSize: 100 }
  receive({ ...user('read2', ''), tool_use_result: { file } })
  assert.match(turn.tools[1].result.file.base64, /show_image/)
  assert.equal(file.base64, pixels)
})

test('redirected Python and isolated Python with explicit UTF-8 preserve Chinese through Git Bash', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'shop-python-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const env = await prepareShell(folder)
  const shell = env.CLAUDE_CODE_GIT_BASH_PATH ?? 'bash'
  const source = 'import sys; print("\\u671b\\u6c5f\\u8def\\u5e97 \\u5916\\u5356"); print(sys.stdout.encoding)'
  for (const flags of ['', '-I -X utf8']) {
    const result = spawnSync(shell, ['-c', `python ${flags} -c '${source}'`], { env, encoding: 'utf8', timeout: 15_000 })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /望江路店 外卖/)
    assert.match(result.stdout.toLowerCase(), /utf-8/)
  }
})
