import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { runAgent } from '../desktop-dist/agent.mjs'
import { SteeringInput } from '../desktop-dist/steering.mjs'

test('live SDK consumes a user correction submitted during a running tool', { timeout: 150_000 }, async (t) => {
  assert.ok(process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY)
  const workspace = await mkdtemp(join(tmpdir(), 'shop-steering-'))
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
  const configDir = join(workspace, 'profile')
  await mkdir(configDir)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Live steering timed out')), 120_000)
  t.after(() => clearTimeout(timer))
  const updates = []
  const input = new SteeringInput((message) => { updates.push(message); console.log('Steering:', message.status) })
  const id = randomUUID()
  let submitted = false
  let answer = ''
  await runAgent({ workspace, configDir, controller, previous: [], steering: input,
    message: '先调用一次 Bash 执行 sleep 4，等待完成，再回复 ORIGINAL_TARGET。不要省略工具。',
    emit(event) {
      if (event.type === 'tool_start' && !submitted) {
        submitted = true
        input.submit(id, '修改最终要求：不要回复原来的标记，最终只回复 STEERING_ACCEPTED_7391。')
      }
      if (event.type === 'assistant_delta') answer += event.text
    },
  })
  assert.ok(submitted)
  assert.match(answer, /STEERING_ACCEPTED_7391/)
  assert.equal(updates.at(-1)?.status, 'received')
})

test('live SDK cancellation closes an open input stream and settles queued corrections', { timeout: 150_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'shop-steering-cancel-'))
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
  const configDir = join(workspace, 'profile')
  await mkdir(configDir)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Live cancellation timed out')), 90_000)
  t.after(() => clearTimeout(timer))
  const input = new SteeringInput()
  let submitted = false
  let stoppedAt = 0
  await assert.rejects(runAgent({ workspace, configDir, controller, previous: [], steering: input,
    message: '只调用一次 Bash 执行 sleep 30，等待完成，不要后台执行。',
    emit(event) {
      if (event.type === 'tool_start' && !submitted) {
        submitted = true
        input.submit(randomUUID(), '结束后补充一句说明。')
        stoppedAt = Date.now()
        controller.abort(new Error('已停止回复。'))
      }
    },
  }))
  assert.ok(submitted)
  assert.ok(Date.now() - stoppedAt < 15_000)
  assert.equal(input.pending, false)
  assert.ok([...input.messages.values()].every((message) => message.status === 'failed' || message.status === 'received'))
})
