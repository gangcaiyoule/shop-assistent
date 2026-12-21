import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeishuConfigStore } from '../desktop-dist/feishu/config.mjs'
import { FeishuThreadStore } from '../desktop-dist/feishu/thread-store.mjs'
import { FeishuChannel } from '../desktop-dist/feishu/channel.mjs'
import { createSdkEventHandler } from '../desktop-dist/sdk-events.mjs'

const APP_ID = 'cli_0123456789abcdef'
const OWNER = 'ou_owner0000000001'
const STRANGER = 'ou_stranger000001'
const CHAT = 'oc_chat0000000000001'
const BOT = 'ou_lantern000000001'

const cipher = {
  available: () => true,
  encrypt: (value) => `enc:${Buffer.from(value, 'utf8').toString('base64')}`,
  decrypt: (value) => Buffer.from(value.slice(4), 'base64').toString('utf8'),
}

function message({ openId = OWNER, text = '你好', messageId = 'om_1', chatId = CHAT, chatType = 'p2p', senderType = 'user', rootId } = {}) {
  return {
    message: { message_id: messageId, chat_id: chatId, chat_type: chatType, message_type: 'text', ...(rootId ? { root_id: rootId } : {}), content: JSON.stringify({ text }) },
    sender: { sender_type: senderType, sender_id: { open_id: openId } },
  }
}

async function flush() {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    for (let index = 0; index < 20; index += 1) await Promise.resolve()
  }
}

async function fixture(t, emitAnswer = (emit, text) => emit({ type: 'assistant_final', text }), botOpenId = BOT, controls) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-feishu-channel-'))
  const store = new FeishuConfigStore(join(directory, 'feishu-channel.json'), cipher)
  const calls = { replies: [], sends: [], images: [], reactions: [], uploads: [], order: [], chats: [], starts: 0, closes: 0 }
  let hooks
  let failCard = false
  let failRender = false
  let answer = (text) => `收到：${text}`
  const channel = new FeishuChannel({
    store,
    ...(controls ? { threadStore: new FeishuThreadStore(join(directory, 'threads.json')), ...controls } : {}),
    createTransport: (_config, nextHooks) => {
      hooks = nextHooks
      return {
        botOpenId,
        async start() { calls.starts += 1; hooks.onState('connected') },
        async close() { calls.closes += 1 },
        async reply(messageId, content, replyInThread) { calls.replies.push({ messageId, content, replyInThread }); calls.order.push(`reply:${content.kind}`) },
        async listMessages() { return [] },
        async send(chatId, content) {
          if (failCard && content.kind === 'card') throw new Error('card rejected')
          calls.sends.push({ chatId, content })
          calls.order.push(`send:${content.kind}`)
        },
        async uploadImage(png) { calls.uploads.push(png); calls.order.push('upload'); return `img_${calls.uploads.length}` },
        async replyImage(messageId, imageKey) { calls.images.push({ messageId, imageKey }); calls.order.push('replyImage') },
        async addReaction(messageId, emojiType) { calls.reactions.push({ messageId, emojiType }); calls.order.push(`reaction:${emojiType}`) },
        async sendImage(chatId, imageKey) { calls.images.push({ chatId, imageKey }); calls.order.push('sendImage') },
      }
    },
    renderPicture: async (html) => {
      if (failRender) throw new Error('render failed')
      calls.renders = (calls.renders ?? 0) + 1
      calls.renderedHtml = html
      return Buffer.from('png')
    },
    runChat: async (runId, text, conversationId, _context, origin) => {
      calls.chats.push({ runId, text, conversationId, origin })
      await emitAnswer((event) => channel.handleWorkerReply({ runId, event }), answer(text), runId)
    },
    cancelRun: async (runId) => { calls.cancelled = runId; await controls?.cancelRun?.(runId) },
    listTasks: async () => [],
    runTaskNow: async () => ({}),
    cancelTask: async () => {},
    onStatus: () => {},
  })
  t.after(async () => {
    await channel.shutdown()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    channel, store, calls,
    emit: (event) => hooks?.onEvent(event),
    setFailCard: (value) => { failCard = value },
    setFailRender: (value) => { failRender = value },
    setAnswer: (value) => { answer = value },
  }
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

test('group replies open and stay inside a Feishu topic', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit({ message: { message_id: 'om_group', chat_id: CHAT, chat_type: 'group', message_type: 'text', content: JSON.stringify({ text: '@_user_1 帮我看一下本周销量' }), mentions: [{ key: '@_user_1', id: { open_id: BOT } }] }, sender: { sender_type: 'user', sender_id: { open_id: OWNER } } })
  await flush()

  const reply = calls.replies.find((entry) => entry.messageId === 'om_group')
  assert.equal(reply.replyInThread, true)
  assert.deepEqual(calls.reactions.map(({ messageId, emojiType }) => ({ messageId, emojiType })), [
    { messageId: 'om_group', emojiType: 'Get' },
    { messageId: 'om_group', emojiType: 'DONE' },
  ])
  assert.equal(calls.replies.some((entry) => entry.content.kind === 'text' && /正在分析|我来整理/.test(entry.content.text)), false)
})

test('a group mention of someone else is ignored, even for a command', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  const onlyManager = message({ chatType: 'group', messageId: 'om_manager', text: '@_user_1 今天你就早点下班吧' })
  onlyManager.message.mentions = [{ key: '@_user_1', id: { open_id: STRANGER } }]
  const managerCommand = message({ chatType: 'group', messageId: 'om_manager_command', text: '@_user_1 帮助' })
  managerCommand.message.mentions = onlyManager.message.mentions
  emit(onlyManager)
  emit(managerCommand)
  await flush()
  assert.deepEqual(calls.order, [])
  assert.deepEqual(calls.chats, [])

  const both = message({ chatType: 'group', messageId: 'om_both', text: '@_user_1 @_user_2 帮我看销量' })
  both.message.mentions = [...onlyManager.message.mentions, { key: '@_user_2', id: { open_id: BOT } }]
  emit(both)
  await flush()
  assert.equal(calls.chats.length, 1)
  assert.equal(calls.chats[0].text, '帮我看销量')
  assert.deepEqual(calls.order, ['reaction:Get', 'reply:card', 'reaction:DONE'])
})

test('group mentions are ignored when the bot identity lookup failed', async (t) => {
  const { channel, calls, emit } = await fixture(t, undefined, null)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  const mentioned = message({ chatType: 'group', messageId: 'om_unknown_bot', text: '@_user_1 帮我看销量' })
  mentioned.message.mentions = [{ key: '@_user_1', id: { open_id: BOT } }]
  emit(mentioned)
  await flush()
  assert.deepEqual(calls.order, [])
  assert.deepEqual(calls.chats, [])
})

test('only the completed SDK message is sent after the chat succeeds', async (t) => {
  let finishChat
  const chatDone = new Promise((resolve) => { finishChat = resolve })
  const { channel, calls, emit } = await fixture(t, async (emitEvent) => {
    const receive = createSdkEventHandler(emitEvent)
    const stream = (event) => receive({ type: 'stream_event', event })
    const complete = (id, uuid, content, stop_reason) => receive({
      type: 'assistant', uuid, message: { id, content, stop_reason },
    })
    complete('before', 'before', [
      { type: 'text', text: '我先核对销售数据。' },
      { type: 'tool_use', id: 'lookup', name: 'Read', input: {} },
    ], 'tool_use')
    receive({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'lookup', content: '工具原始结果' }] } })
    complete('progress', 'progress', [{ type: 'text', text: '我再看一下渠道。' }], 'tool_use')
    stream({ type: 'message_start', message: { id: 'answer' } })
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: '结论：小幅下降。' } })
    complete('answer', 'answer-1', [{ type: 'text', text: '结论：小幅下降。' }])
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: '\n\n营业额下降 2.5%。' } })
    complete('answer', 'answer-2', [{ type: 'text', text: '\n\n营业额下降 2.5%。' }], 'end_turn')
    stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
    await chatDone
  })
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  emit(message({ messageId: 'om_final' }))
  await flush()
  assert.deepEqual(calls.order, ['reaction:Get'])
  finishChat()
  await flush()

  assert.deepEqual(calls.order, ['reaction:Get', 'reply:card', 'reaction:DONE'])
  assert.equal(calls.replies[0].content.card.body.elements[0].content, '结论：小幅下降。\n\n营业额下降 2.5%。')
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

test('html-preview diagrams are rasterized and sent as images', async (t) => {
  const { channel, calls, emit, setAnswer } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  setAnswer(() => '先看结论\n\n```html-preview\n<section style="color:#0a0"><b>图解</b></section>\n```\n\n再看后续')
  emit(message({ text: '画个图', messageId: 'om_pic' }))
  await flush()

  assert.equal(calls.renders, 1)
  assert.match(calls.renderedHtml, /图解/)
  assert.equal(calls.images.length, 1)
  assert.equal(calls.images[0].messageId, 'om_pic')
  assert.equal(calls.images[0].imageKey, 'img_1')
  const cards = calls.replies.filter((reply) => reply.content.kind === 'card').map((reply) => JSON.stringify(reply.content.card))
  assert.equal(cards.length, 2)
  assert.match(cards[0], /先看结论/)
  assert.match(cards[1], /再看后续/)
  assert.deepEqual(calls.order, ['reaction:Get', 'reply:card', 'upload', 'replyImage', 'reply:card', 'reaction:DONE'])
})

test('a failed diagram render falls back to a note', async (t) => {
  const { channel, calls, emit, setAnswer, setFailRender } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })

  setFailRender(true)
  setAnswer(() => '前文\n```html-preview\n<div>图</div>\n```')
  emit(message({ text: '画个图', messageId: 'om_fail' }))
  await flush()

  assert.equal(calls.images.length, 0)
  assert.match(texts(calls).join('\n'), /图解没能在飞书里生成/)
})

test('task reports with diagrams send a header, text and image', async (t) => {
  const { channel, calls, emit } = await fixture(t)
  await channel.initialize()
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })
  emit(message({ text: '每天提醒我', messageId: 'om_task' }))
  await flush()
  calls.sends.length = 0
  calls.images.length = 0

  const result = await channel.notifyTask({
    title: '调研原料价格 · 已完成', body: '摘要', taskId: 't1', runId: 'r1', status: 'succeeded',
    output: '结论\n```html-preview\n<div>价格图</div>\n```',
  })
  assert.equal(result.delivered, true)
  const cards = calls.sends.filter((send) => send.content.kind === 'card')
  assert.ok(cards.length >= 2)
  assert.match(JSON.stringify(cards[0].content.card), /调研原料价格/)
  assert.equal(calls.images.length, 1)
  assert.equal(calls.images[0].chatId, CHAT)
})

test('notifications are skipped when the channel is off', async (t) => {
  const { channel } = await fixture(t)
  await channel.initialize()
  const result = await channel.notifyTask({ title: 'x', body: 'y', taskId: 't', runId: 'r', status: 'succeeded' })
  assert.equal(result.delivered, false)
  assert.equal(result.skipped, true)
})


test('routes two parallel Feishu topics by thread and deduplicates a runtime correction', async (t) => {
  const finishes = new Map()
  const guidance = []
  const { channel, calls, emit } = await fixture(t, (send, text, runId) => new Promise((resolve, reject) => {
    finishes.set(runId, { send, text, resolve, reject })
  }), BOT, {
    steerRun: async (runId, id, text) => { guidance.push({ runId, id, text }) },
    cancelRun: async runId => { finishes.get(runId).reject(new Error('已停止回复。')) },
  })
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })
  for (const id of ['A', 'B']) {
    const event = message({ text: `调研 ${id}`, messageId: id, chatType: 'group' })
    event.message.mentions = [{ id: { open_id: BOT } }]
    emit(event)
  }
  await flush()
  assert.equal(calls.chats.length, 2)
  const a = calls.chats.find(chat => chat.origin.threadId === 'A')
  const b = calls.chats.find(chat => chat.origin.threadId === 'B')
  const correction = message({ text: '只查大学城，补上差评', messageId: 'guide-A', rootId: 'A', chatType: 'group' })
  emit(correction)
  emit(correction)
  await flush()
  assert.equal(guidance.length, 1)
  assert.equal(guidance[0].runId, a.runId)
  assert.equal(calls.chats.length, 2)

  emit(message({ text: '算了不用了。', messageId: 'stranger', rootId: 'A', openId: STRANGER, chatType: 'group' }))
  emit(message({ text: '停止', messageId: 'ambiguous', chatType: 'group' }))
  await flush()
  assert.equal(calls.cancelled, undefined)
  assert.match(rendered(calls), /请让任务发起人|多个任务/)

  emit(message({ text: '算了不用了。', messageId: 'stop-A', rootId: 'A', chatType: 'group' }))
  await flush()
  assert.equal(calls.cancelled, a.runId)
  assert.ok(calls.replies.some(reply => reply.messageId === 'A' && reply.content.text === '已停止。'))
  assert.doesNotMatch(rendered(calls), /当前对话正在回复|这次没能完成/)
  finishes.get(b.runId).send({ type: 'assistant_final', text: 'B 正常完成' })
  finishes.get(b.runId).resolve()
  await flush()
  assert.match(rendered(calls), /B 正常完成/)
})

test('recognizes a saved paused topic and dispatches an authorized resume to the same task', async (t) => {
  const resumes = []
  let paused
  const { channel, calls, emit } = await fixture(t, undefined, BOT, {
    taskTarget: async conversationId => paused?.conversationId === conversationId ? paused : undefined,
    resumeRun: async (...args) => resumes.push(args),
  })
  await channel.save({ enabled: true, appId: APP_ID, secret: 'app-secret', allowedOpenIds: [OWNER] })
  const root = message({ text: '竞品调研', messageId: 'ROOT', chatType: 'group' })
  root.message.mentions = [{ id: { open_id: BOT } }]
  emit(root)
  await flush()
  const original = calls.chats[0]
  paused = { id: 'task-1', state: 'paused', runId: original.runId, conversationId: original.conversationId, origin: original.origin }
  emit(message({ text: '先暂停一下', messageId: 'pause-again', rootId: 'ROOT', chatType: 'group' }))
  emit(message({ text: '继续调研', messageId: 'resume', rootId: 'ROOT', chatType: 'group' }))
  await flush()
  assert.equal(resumes.length, 1)
  assert.notEqual(resumes[0][0], original.runId)
  assert.deepEqual(resumes[0].slice(1, 3), [original.conversationId, 'task-1'])
  assert.equal(calls.chats.length, 1)
})


test('control receipts survive a new thread-store instance and preserve legacy topic mappings', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lantern-feishu-receipts-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'topics.json')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(file, JSON.stringify([{ threadId: 'old-topic', conversationId: 'old-chat', chatId: CHAT }]))
  const first = new FeishuThreadStore(file)
  assert.equal(await first.claimControl('stop-message'), true)
  const restarted = new FeishuThreadStore(file)
  assert.equal(await restarted.claimControl('stop-message'), false)
  assert.equal((await restarted.get('old-topic')).conversationId, 'old-chat')
})
