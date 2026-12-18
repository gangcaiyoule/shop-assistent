import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeishuConfigStore } from '../desktop-dist/feishu/config.mjs'
import { FeishuChannel } from '../desktop-dist/feishu/channel.mjs'

const APP_ID = 'cli_0123456789abcdef'
const OWNER = 'ou_owner0000000001'
const STRANGER = 'ou_stranger000001'
const CHAT = 'oc_chat0000000000001'

const cipher = {
  available: () => true,
  encrypt: (value) => `enc:${Buffer.from(value, 'utf8').toString('base64')}`,
  decrypt: (value) => Buffer.from(value.slice(4), 'base64').toString('utf8'),
}

function message({ openId = OWNER, text = '你好', messageId = 'om_1', chatId = CHAT, chatType = 'p2p', senderType = 'user' } = {}) {
  return {
    message: { message_id: messageId, chat_id: chatId, chat_type: chatType, message_type: 'text', content: JSON.stringify({ text }) },
    sender: { sender_type: senderType, sender_id: { open_id: openId } },
  }
}

async function flush() {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    for (let index = 0; index < 20; index += 1) await Promise.resolve()
  }
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-feishu-channel-'))
  const store = new FeishuConfigStore(join(directory, 'feishu-channel.json'), cipher)
  const calls = { replies: [], sends: [], chats: [], starts: 0, closes: 0 }
  let hooks
  let failCard = false
  const channel = new FeishuChannel({
    store,
    createTransport: (_config, nextHooks) => {
      hooks = nextHooks
      return {
        async start() { calls.starts += 1; hooks.onState('connected') },
        async close() { calls.closes += 1 },
        async reply(messageId, content) { calls.replies.push({ messageId, content }) },
        async send(chatId, content) {
          if (failCard && content.kind === 'card') throw new Error('card rejected')
          calls.sends.push({ chatId, content })
        },
      }
    },
    runChat: async (runId, text) => {
      calls.chats.push({ runId, text })
      channel.handleWorkerReply({ runId, event: { type: 'assistant_delta', text: `收到：${text}` } })
    },
    cancelRun: async (runId) => { calls.cancelled = runId },
    listTasks: async () => [],
    runTaskNow: async () => ({}),
    cancelTask: async () => {},
    onStatus: () => {},
  })
  t.after(async () => {
    await channel.shutdown()
    await rm(directory, { recursive: true, force: true })
  })
  return { channel, store, calls, emit: (event) => hooks?.onEvent(event), setFailCard: (value) => { failCard = value } }
}

const texts = (calls) => calls.replies.filter((reply) => reply.content.kind === 'text').map((reply) => reply.content.text)
const rendered = (calls) => calls.replies.map((reply) => reply.content.kind === 'card' ? JSON.stringify(reply.content.card) : reply.content.text).join('\n')

test('starts disabled and connects after a valid save', async (t) => {
  const { channel, calls } = await fixture(t)
  await channel.initialize()
  assert.equal(channel.status().state, 'unconfigured')
  assert.equal(calls.starts, 0)

  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })
  assert.equal(channel.status().state, 'connected')
  assert.equal(channel.status().secretSet, true)
  assert.equal(calls.starts, 1)

  await assert.rejects(() => channel.save({ enabled: true, appId: 'bad-id', secret: 'x' }), /App ID/)
})

test('unknown users get a pairing prompt instead of running the agent', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit(message({ openId: STRANGER, text: '帮我分析一下', messageId: 'om_stranger' }))
  await flush()

  assert.equal(calls.chats.length, 0)
  assert.match(texts(calls).at(-1) ?? '', new RegExp(STRANGER))
  assert.equal(channel.status().pending.length, 1)
  assert.equal(channel.status().pending[0].openId, STRANGER)

  await channel.approve(STRANGER)
  assert.deepEqual(channel.status().allowedOpenIds, [OWNER, STRANGER])
  assert.equal(channel.status().pending.length, 0)
})

test('authorized messages run through the shared chat pipeline once', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  const event = message({ text: '本周销量为什么下降', messageId: 'om_chat' })
  emit(event)
  await flush()
  assert.equal(calls.chats.length, 1)
  assert.equal(calls.chats[0].text, '本周销量为什么下降')
  assert.match(rendered(calls), /收到：本周销量为什么下降/)
  const answer = calls.replies.filter((reply) => reply.content.kind === 'card').at(-1)
  assert.equal(answer.content.card.schema, '2.0')
  assert.equal(answer.content.card.body.elements[0].tag, 'markdown')
  assert.match(answer.content.card.body.elements[0].content, /^收到：/)

  // Feishu retries a push when the first attempt times out; the message id must be deduplicated.
  emit(event)
  await flush()
  assert.equal(calls.chats.length, 1)
})

test('bot messages are ignored to avoid reply loops', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit(message({ senderType: 'app', openId: 'ou_bot000000000001', messageId: 'om_bot' }))
  await flush()
  assert.equal(calls.chats.length, 0)
  assert.equal(calls.replies.length, 0)
})

test('helpers answer help and task list without invoking the agent', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit(message({ text: '帮助', messageId: 'om_help' }))
  await flush()
  assert.match(texts(calls).at(-1) ?? '', /我在飞书里接着店知干活/)

  emit(message({ text: '任务', messageId: 'om_tasks' }))
  await flush()
  assert.match(texts(calls).at(-1) ?? '', /还没有定时任务/)
  assert.equal(calls.chats.length, 0)
})

test('scheduled task reports go to the last chat and fall back to text', async (t) => {
  const { channel, calls, emit, setFailCard } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit(message({ text: '每天九点提醒我', messageId: 'om_notify' }))
  await flush()

  const notification = {
    title: '昨日销售日报 · 已完成', body: '今天卖了 10 杯', taskId: 'task-1', runId: 'run-1',
    status: 'succeeded', output: '今天卖了 10 杯咖啡', artifacts: [{ id: 'a1', name: '日报.xlsx', kind: 'file' }],
  }
  const card = await channel.notifyTask(notification)
  assert.equal(card.delivered, true)
  assert.equal(calls.sends.at(-1).chatId, CHAT)
  assert.equal(calls.sends.at(-1).content.kind, 'card')
  assert.equal(calls.sends.at(-1).content.card.schema, '2.0')
  assert.match(JSON.stringify(calls.sends.at(-1).content.card), /日报\.xlsx/)

  setFailCard(true)
  const fallback = await channel.notifyTask(notification)
  assert.equal(fallback.delivered, true)
  assert.equal(calls.sends.at(-1).content.kind, 'text')
  assert.match(calls.sends.at(-1).content.text, /今天卖了 10 杯咖啡/)
})

test('notifications are skipped when the channel is off', async (t) => {
  const { channel } = await fixture(t)
  await channel.initialize()
  const result = await channel.notifyTask({ title: 'x', body: 'y', taskId: 't', runId: 'r', status: 'succeeded' })
  assert.equal(result.delivered, false)
  assert.equal(result.skipped, true)
})
