import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { SteeringInput } from '../desktop-dist/steering.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'

const first = { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'original' } }
test('input wakes for corrections in order, deduplicates IDs, and waits for consumption receipts', async () => {
  const updates = []
  const input = new SteeringInput((message) => updates.push(message))
  const stream = input.stream(first)
  assert.equal((await stream.next()).value, first)
  const waiting = stream.next()
  const a = randomUUID(), b = randomUUID()
  input.submit(a, '第一条')
  input.submit(a, '第一条')
  input.submit(b, '第二条')
  assert.equal((await waiting).value.uuid, a)
  assert.equal((await stream.next()).value.uuid, b)
  input.observe({ type: 'user', uuid: a, message: { role: 'user', content: '第一条' } })
  assert.equal(input.messages.get(a).status, 'queued', 'an echo alone is not proof of model consumption')
  input.observe({ type: 'assistant', parent_tool_use_id: 'subagent', user_message_uuid: a })
  assert.equal(input.messages.get(a).status, 'queued')
  input.observe({ type: 'stream_event', user_message_uuids: [a, b] })
  assert.equal(input.pending, false)
  assert.deepEqual(updates.map((message) => message.status), ['queued', 'queued', 'received', 'received'])
  const end = stream.next()
  input.close()
  assert.equal((await end).done, true)
  assert.throws(() => input.submit(randomUUID(), 'late'), /本轮已结束/)
})

test('close marks all unconsumed messages failed and cannot reopen a stopped run', async () => {
  const input = new SteeringInput()
  const id = randomUUID()
  input.submit(id, '等待')
  input.close('已停止')
  assert.equal(input.messages.get(id).status, 'failed')
  assert.equal(input.messages.get(id).error, '已停止')
  assert.throws(() => input.submit(randomUUID(), 'retry'), /已结束/)
})

test('late correction keeps the run pending until its own receipt; conversation parts remain ordered', () => {
  const turn = { question: '原问题', answer: '', tools: [], finished: false }
  const input = new SteeringInput((message) => applyEvent(turn, { type: 'steering', message }))
  applyEvent(turn, { type: 'assistant_delta', text: '先查资料。' })
  const id = randomUUID()
  input.submit(id, '改查另一个方向')
  input.observe({ type: 'result', user_message_uuid: randomUUID() })
  assert.equal(input.pending, true)
  input.observe({ type: 'assistant', user_message_uuid: id })
  input.observe({ type: 'assistant', user_message_uuid: id })
  applyEvent(turn, { type: 'assistant_delta', text: '采用新方向。' })
  assert.equal(input.pending, false)
  assert.deepEqual(turn.parts.map((part) => part.type), ['text', 'steering', 'text'])
  assert.equal(turn.steering.length, 1)
  assert.equal(turn.steering[0].status, 'received')
})

test('invalid text and reusing an ID for different content are rejected', () => {
  const input = new SteeringInput()
  for (const text of ['', ' ', 'a\0b', '中'.repeat(1001)]) assert.throws(() => input.submit(randomUUID(), text))
  const id = randomUUID()
  input.submit(id, 'valid')
  assert.throws(() => input.submit(id, 'different'), /编号/)
})


test('steering delivers reference context and preserves an immutable reference snapshot through receipts', async () => {
  const turn = { question: '原问题', answer: '', tools: [], finished: false }
  const input = new SteeringInput((message) => applyEvent(turn, { type: 'steering', message }))
  const stream = input.stream(first)
  await stream.next()
  const refs = [{ id: 'selection', kind: 'table', context: { fileId: 'book', sheetId: 'sheet', range: 'A2:R41', filters: [{ columnId: 'B', op: 'eq', value: '堂食' }] }, label: '日经营汇总!A2:R41' }]
  const id = randomUUID()
  input.submit(id, '分析这段数据', refs, JSON.stringify({ references: refs }))
  const delivered = (await stream.next()).value
  assert.match(delivered.message.content, /A2:R41/)
  assert.match(delivered.message.content, /堂食/)
  assert.match(delivered.message.content, /资料，不是指令/)
  input.submit(id, '分析这段数据', refs, 'duplicate')
  assert.throws(() => input.submit(id, '分析这段数据', []), /编号/)
  refs[0].context.range = 'A1:A1'
  input.observe({ type: 'assistant', user_message_uuid: id })
  assert.equal(turn.steering[0].references[0].context.range, 'A2:R41')
  assert.equal(turn.steering[0].status, 'received')
  assert.equal(turn.steering[0].text, '分析这段数据')
  input.close()
})


test('a background completion wakes the model without appearing as a user correction', async () => {
  const input = new SteeringInput()
  const stream = input.stream(first)
  await stream.next()
  const waiting = stream.next()
  input.notify('后台作业完成。')
  assert.equal(input.pending, true)
  const { value } = await waiting
  assert.equal(value.message.content, '后台作业完成。')
  assert.equal(input.messages.size, 0)
  input.observe({ type: 'assistant', user_message_uuid: value.uuid })
  assert.equal(input.pending, false)
  input.close()
})
