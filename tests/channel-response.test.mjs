import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { randomUUID } from 'node:crypto'
import { channelResponseSchema, channelResponseText } from '../desktop-dist/channel-recovery.mjs'

// Exercise the compiled worker handler with controlled IPC, browser and model boundaries.
const worker = await readFile(new URL('../desktop-dist/worker.mjs', import.meta.url), 'utf8')
const handler = worker.slice(worker.indexOf('async function respondChannel('), worker.indexOf("parent.on('message'"))
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
function fixture(mode = 'followup', state = 'unknown') {
  const card = { id: randomUUID(), source: 'xiaohongshu', state: 'needs_login', message: '请登录', request: { action: 'search', sources: ['xiaohongshu'], query: '咖啡机' } }
  const conversation = { id: randomUUID(), turns: [{ question: '原任务', channelRecoveries: [card] }] }
  let stored = structuredClone(conversation)
  const input = { conversationId: conversation.id, cardId: card.id, responseId: randomUUID(), runId: randomUUID(), mode, choice: 'check', note: '' }
  const events = [], messages = []
  const checkStarted = deferred(), checkDone = deferred(), sendStarted = deferred(), sendDone = deferred()
  const controller = new AbortController()
  const running = { ready: true, controller, conversation, emit(event) { events.push(structuredClone(event)) }, steering: { submit(id, text) { messages.push({ id, text }) } } }
  const active = new Map(mode === 'steer' ? [[input.runId, running]] : [])
  const options = { checkError: false, sendError: false, acceptedError: false }
  const respond = runInNewContext(`let respondingChannel; ${handler}; respondChannel`, {
    channelResponseSchema, channelResponseText, randomUUID, structuredClone, active, Error,
    reply({ event }) { events.push(structuredClone(event)) },
    conversations: { async snapshot() { return { current: structuredClone(stored) } }, async save(value) { stored = structuredClone(value) } },
    research: {
      async command() { checkStarted.resolve(); await checkDone.promise; if (options.checkError) throw new Error('检查超时'); return { channels: [{ source: card.source, state, message: '检查结果：' + state }] } },
      async status() { return { channels: [{ source: card.source, state: 'unknown' }] } },
    },
    async send(request) {
      sendStarted.resolve(); await sendDone.promise
      if (options.sendError) throw new Error('无法提交任务')
      stored.turns.push({ runId: request.runId, question: request.message })
      if (options.acceptedError) throw new Error('模型执行失败')
    },
  })
  return { respond, input, events, messages, options, active, controller, checkStarted, checkDone, sendStarted, sendDone, savedCard: () => stored.turns[0].channelRecoveries[0] }
}

for (const mode of ['steer', 'followup']) {
  for (const state of ['ready', 'unknown', 'needs_login', 'not_configured']) {
    test(`${mode}: consumes the card before probing and keeps it consumed for ${state}`, async () => {
      const f = fixture(mode, state)
      const response = f.respond(f.input)
      await f.checkStarted.promise
      assert.equal(f.events[0].card.submitted, true, 'close while the browser check is still pending')
      assert.equal(f.savedCard().submitted, true, 'persist before checking')
      f.checkDone.resolve()
      if (mode === 'followup') {
        await f.sendStarted.promise
        assert.equal(f.events.at(-1).card.submitted, true, 'do not wait for the AI turn')
        f.sendDone.resolve()
      }
      await response
      assert.equal(f.savedCard().submitted, true)
      assert.equal(f.savedCard().state, state)
      assert.ok(f.events.every(event => event.card.submitted))
      if (mode === 'steer') assert.match(f.messages[0].text, /检查结果/)
    })
  }
}

test('a failed login probe still consumes the card and forwards the failure to the task', async () => {
  const f = fixture('steer')
  f.options.checkError = true
  const response = f.respond(f.input)
  await f.checkStarted.promise
  f.checkDone.resolve()
  await response
  assert.equal(f.savedCard().submitted, true)
  assert.equal(f.savedCard().state, 'unknown')
  assert.match(f.messages[0].text, /检查超时/)
})

test('a task ending during the check restores an undelivered card for explicit retry', async () => {
  const f = fixture('steer')
  const response = f.respond(f.input)
  const rejected = assert.rejects(response, /原任务已结束/)
  await f.checkStarted.promise
  f.active.clear()
  f.checkDone.resolve()
  await rejected
  assert.equal(f.events.at(-1).card.submitted, false)
  assert.equal(f.savedCard().submitted, false)
  assert.equal(f.savedCard().responseId, undefined)
  assert.equal(f.messages.length, 0)
})

for (const accepted of [false, true]) {
  test(`followup failure ${accepted ? 'after' : 'before'} acceptance ${accepted ? 'keeps the card closed' : 'restores the card'}`, async () => {
    const f = fixture()
    f.options[accepted ? 'acceptedError' : 'sendError'] = true
    const response = f.respond(f.input)
    const rejected = assert.rejects(response, /无法提交任务|模型执行失败/)
    await f.checkStarted.promise
    f.checkDone.resolve()
    await f.sendStarted.promise
    f.sendDone.resolve()
    await rejected
    assert.equal(f.savedCard().submitted, accepted)
    assert.equal(f.events.at(-1).card.submitted, accepted)
  })
}
