import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createStoreService, replyViolation } from '../desktop-dist/xianyu-store-service.mjs'
import { storeReplyInput } from '../desktop-dist/xianyu-store-agent.mjs'
import { StoreBrowserError } from '../desktop-dist/xianyu-store-browser.mjs'

const product = { itemId: '123', title: '吹风机', enabled: true, price: 150, floorPrice: 130, facts: '配件齐全，有划痕。', shipping: '江浙沪包邮', dispatch: '付款后两天内', instructions: '不主动降价' }
const reply = { action: 'reply', text: '杭州可以包邮，付款后两天内发出。', intent: 'question', basis: '运费与发货规则' }
const buyer = (key = 'm1', text = '杭州包邮吗？') => ({ key, direction: 'buyer', text })
async function until(fn) { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await delay(10) } throw Error('timed out') }
async function fixture(t, overrides = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-store-'))
  const data = { account: '测试店主', key: 'c1', name: '测试买家', itemId: '123', messages: [buyer()], signature: 'v1', unread: true, sent: [] }
  const session = {
    async scan() { if (overrides.gate) throw overrides.gate; return { account: data.account, conversations: [{ key: data.key, name: data.name, active: true, unread: data.unread }] } },
    async read(key) { return structuredClone({ ...data, key }) },
    async send(thread, text, signal) {
      data.sent.push(text)
      if (overrides.send) return overrides.send(thread, text, signal, data)
      data.messages.push({ key: 'out-' + data.sent.length, direction: 'seller', text, delivery: 'confirmed' }); data.signature += 's'; data.unread = false
      return 'confirmed'
    }, async show() {},
    ...(overrides.payment ? { payment: (...args) => overrides.payment(...args) } : {}),
  }
  const browser = { connected: () => true, async open() {}, async session(signal, callback) { return callback(session) } }
  let decisions = 0
  const decide = async (...args) => { decisions++; return overrides.decide ? overrides.decide(...args) : reply }
  const service = createStoreService(profile, { browser, decide, intervalMs: 10, now: overrides.now, onHandoff: overrides.onHandoff })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  await service.command({ method: 'save', config: { products: [product], intervalSeconds: 15 } })
  return { service, data, profile, browser, decide, decisions: () => decisions }
}
const status = service => service.command({ method: 'status' })
test('requires valid product rules and does not start from status or a restart', async t => {
  const f = await fixture(t)
  assert.equal((await status(f.service)).state, 'stopped')
  await assert.rejects(async () => f.service.command({ method: 'save', config: { products: [{ ...product, floorPrice: 200 }], intervalSeconds: 15 } }))
  const restarted = createStoreService(f.profile, { browser: f.browser, decide: f.decide }); t.after(() => restarted.dispose())
  assert.equal((await status(restarted)).state, 'stopped'); assert.equal(f.data.sent.length, 0)
})
test('new buyer query is answered once, records basis and confirmation, survives restart', async t => {
  const f = await fixture(t); await f.service.command({ method: 'start' })
  await until(async () => (await status(f.service)).records.some(r => r.status === 'confirmed'))
  await delay(50); assert.equal(f.data.sent.length, 1)
  await f.service.command({ method: 'stop' }); f.data.messages = [buyer()]; f.data.unread = true
  const restarted = createStoreService(f.profile, { browser: f.browser, decide: f.decide, intervalMs: 10 }); t.after(() => restarted.dispose())
  await restarted.command({ method: 'start' }); await delay(60); assert.equal(f.data.sent.length, 1)
  const saved = JSON.parse(await readFile(join(f.profile, 'xianyu-store/state.json'), 'utf8'))
  assert.ok(saved.records.some(r => r.status === 'confirmed' && r.basis === reply.basis))
  await restarted.dispose()
})
test('unknown item hands off; explicit product binding permits a new response', async t => {
  const f = await fixture(t); f.data.itemId = undefined
  await f.service.command({ method: 'start' })
  await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(f.decisions(), 0); assert.equal(f.data.sent.length, 0)
  await f.service.command({ method: 'bindProduct', key: 'c1', itemId: '123' })
  await until(() => f.data.sent.length === 1)
})
test('uncertain delivery is journalled before sending and never automatically retried', async t => {
  let journal
  const f = await fixture(t, { send: async () => { journal = JSON.parse(await readFile(join(f.profile, 'xianyu-store/state.json'), 'utf8')); return 'uncertain' } })
  await f.service.command({ method: 'start' })
  await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(journal.records[0].status, 'uncertain'); await delay(40); assert.equal(f.data.sent.length, 1)
  await assert.rejects(f.service.command({ method: 'takeover', key: 'c1', human: false }), /待核实/)
  await assert.rejects(f.service.command({ method: 'send', key: 'c1', text: '重发' }), /待核实/)
})
test('takeover interrupts an in-flight model and prevents the generated response', async t => {
  let release, started
  const began = new Promise(r => { started = r })
  const f = await fixture(t, { decide: () => { started(); return new Promise(r => { release = r }) } })
  await f.service.command({ method: 'start' }); await began
  await f.service.command({ method: 'takeover', key: 'c1', human: true }); release(reply)
  await delay(30); assert.equal(f.data.sent.length, 0); assert.equal((await status(f.service)).conversations[0].mode, 'human')
})
test('saving changed rules invalidates in-flight model results', async t => {
  let release, started; const began = new Promise(r => { started = r })
  const f = await fixture(t, { decide: () => { started(); return new Promise(r => { release = r }) } })
  await f.service.command({ method: 'start' }); await began
  await f.service.command({ method: 'save', config: { products: [{ ...product, enabled: false }], intervalSeconds: 15 } }); release(reply)
  await delay(35); assert.equal(f.data.sent.length, 0)
})
test('a manual seller reply detected between scans pauses automation', async t => {
  const f = await fixture(t); f.data.messages = [{ key: 'old-out', direction: 'seller', text: '之前的回复' }]
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).conversations.length)
  f.data.messages.push({ key: 'manual-out', direction: 'seller', text: '我来回复' }, buyer('m2')); f.data.signature = 'manual'; f.data.unread = true
  await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(f.data.sent.length, 0)
})
test('changed incoming messages invalidate an old generated reply', async t => {
  let first = true
  const f = await fixture(t, { decide: async () => { if (first) { first = false; f.data.signature = 'v2'; f.data.messages.push(buyer('m2', '等等，我想问退款')); return reply } return { action: 'handoff', reason: '售后问题' } } })
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(f.data.sent.length, 0)
})
test('account change stops the whole watcher', async t => {
  const f = await fixture(t); f.data.messages = [{ key: 'old', direction: 'seller', text: '旧回复' }]
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).lastCheckedAt)
  f.data.account = '另一个账号'
  await until(async () => (await status(f.service)).state === 'blocked')
  assert.match((await status(f.service)).message, /账号/); assert.equal(f.data.sent.length, 0)
})
test('platform rate limit persists a cooldown across service restarts', async t => {
  const f = await fixture(t, { gate: new StoreBrowserError('rate_limited', '限流'), now: () => 1000 })
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).state === 'blocked')
  const restarted = createStoreService(f.profile, { browser: f.browser, decide: f.decide, now: () => 1001 }); t.after(() => restarted.dispose())
  await assert.rejects(restarted.command({ method: 'start' }), /冷却/)
})
test('manual response requires takeover; confirmed manual response is recorded', async t => {
  const f = await fixture(t); f.data.messages = [{ key: 'old', direction: 'seller', text: '旧回复' }]
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).conversations.length)
  await assert.rejects(f.service.command({ method: 'send', key: 'c1', text: '人工回复' }), /先接手/)
  await f.service.command({ method: 'takeover', key: 'c1', human: true })
  const s = await f.service.command({ method: 'send', key: 'c1', text: '人工回复' }); assert.ok(s.records.some(r => r.basis === '店主手动回复' && r.status === 'confirmed'))
})
test('malformed persisted state blocks all actions instead of resetting the duplicate ledger', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'shop-store-bad-')); t.after(() => rm(profile, { recursive: true, force: true }))
  await mkdir(join(profile, 'xianyu-store')); await writeFile(join(profile, 'xianyu-store/state.json'), '{broken')
  const service = createStoreService(profile, { browser: {}, decide: async () => reply }); t.after(() => service.dispose())
  await assert.rejects(service.command({ method: 'status' }), /资料无法读取/)
})
test('structured pricing and transaction guards reject inconsistent offers and unsupported commitments', () => {
  const thread = { messages: [buyer()] }
  assert.equal(replyViolation(product, thread, reply), undefined)
  for (const d of [
    { ...reply, text: '120元可以', intent: 'bargain', offerPrice: 120 },
    { ...reply, text: '140元可以', intent: 'bargain', offerPrice: 135 },
    { ...reply, text: '140元可以' },
    { ...reply, text: '已经发货' },
    { ...reply, text: '请加微信' },
  ]) assert.ok(replyViolation(product, thread, d))
  assert.ok(replyViolation(product, { messages: [buyer('m', '我已付款，发我卡密')] }, reply))
})
test('a stop request cancels a queued start before the browser can send', async t => {
  const f = await fixture(t)
  const start = f.service.command({ method: 'start' })
  const stop = f.service.command({ method: 'stop' })
  await Promise.all([start, stop]); await delay(20)
  assert.equal((await status(f.service)).state, 'stopped'); assert.equal(f.data.sent.length, 0); assert.equal(f.decisions(), 0)
})
test('a shared platform cooldown blocks starting without extending its deadline', async t => {
  const f = await fixture(t)
  const untilTime = new Date(Date.now() + 100_000).toISOString()
  const s = createStoreService(f.profile, { browser: f.browser, decide: f.decide, platformCooldown: async () => untilTime })
  t.after(() => s.dispose())
  await assert.rejects(s.command({ method: 'start' }), /冷却/)
  assert.equal((await status(s)).retryAfter, untilTime); assert.equal(f.data.sent.length, 0)
})
test('impatient customer causes silent handoff and a merchant notification without calling the model', async t => {
  let notifications = 0; const f = await fixture(t, { onHandoff: () => notifications++ }); f.data.messages = [buyer('angry', '别废话了，转人工')]
  await f.service.command({ method: 'start' })
  await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(f.decisions(), 0); assert.equal(f.data.sent.length, 0)
  assert.match((await status(f.service)).conversations[0].reason, /不耐烦|人工/); assert.equal(notifications, 1)
})
test('routine platform notice does not prevent answering the last real buyer message', async t => {
  const f = await fixture(t); f.data.messages.push({ key: 'notice', direction: 'system', systemKind: 'notice', text: '谨防诈骗' })
  await f.service.command({ method: 'start' }); await until(() => f.data.sent.length === 1)
  assert.equal(f.data.sent[0], reply.text)
})
test('verified paid order delivers configured phrase once and remains deduplicated after restart', async t => {
  const payment = { orderId: '999', itemId: '123', buyerId: '456', sellerAccount: '测试店主', amount: 1 }
  const f = await fixture(t, { payment: async () => payment })
  f.data.peerId = '456'; f.data.orderUrl = 'https://www.goofish.com/order-detail?orderId=999'
  await f.service.command({ method: 'save', config: { products: [{ ...product, price: 1, floorPrice: 1, deliveryText: '十八街' }], intervalSeconds: 15 } })
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).records.some(r => r.action === 'delivery' && r.status === 'confirmed'))
  await delay(30); assert.deepEqual(f.data.sent, ['十八街'])
  await f.service.command({ method: 'stop' }); await f.service.command({ method: 'start' }); await delay(40)
  assert.deepEqual(f.data.sent, ['十八街'])
  const saved = JSON.parse(await readFile(join(f.profile, 'xianyu-store/state.json'), 'utf8'))
  assert.deepEqual(saved.deliveryOrderIds, ['999'])
  await f.service.command({ method: 'stop' }); const restarted = createStoreService(f.profile, { browser: f.browser, decide: f.decide, intervalMs: 10 });
  try { await restarted.command({ method: 'start' }); await delay(35); assert.deepEqual(f.data.sent, ['十八街']) } finally { await restarted.dispose() }
})
test('claimed payment or mismatched official buyer cannot release the delivery secret', async t => {
  const f = await fixture(t, { payment: async () => ({ orderId: '999', itemId: '123', buyerId: 'wrong', sellerAccount: '测试店主', amount: 1 }) })
  f.data.messages = [buyer('pay', '我已付款，发给我')]; f.data.peerId = '456'; f.data.orderUrl = 'https://www.goofish.com/order-detail?orderId=999'
  await f.service.command({ method: 'save', config: { products: [{ ...product, price: 1, floorPrice: 1, deliveryText: '十八街' }], intervalSeconds: 15 } })
  await f.service.command({ method: 'start' }); await until(async () => (await status(f.service)).conversations[0]?.mode === 'human')
  assert.equal(f.data.sent.length, 0)
  assert.ok(replyViolation({ ...product, deliveryText: '十八街' }, { messages: [buyer()] }, { ...reply, text: '地址是十八街' }))
})

test('delivery secret is absent from model product configuration and previous chat context', () => {
 const data = storeReplyInput({ ...product, deliveryText: '十八街' }, { messages: [{ direction: 'seller', text: '十八街' }, buyer()] })
 assert.equal(data.includes('十八街'), false); assert.equal(data.includes('deliveryText'), false); assert.ok(data.includes('杭州包邮'))
})
test('read-only inspection imports recognized conversation without model calls or sending', async t => {
  const f = await fixture(t)
  f.browser.inspect = async () => ({ gate: 'ok', account: f.data.account, conversations: [{ key: f.data.key, name: f.data.name, unread: true, active: true }], activeKey: f.data.key, itemId: '123', messages: f.data.messages, diagnostic: { at: new Date().toISOString(), skipped: 1, rejected: 0, messageCount: 1, checks: [{ label: '登录账号', ok: true, detail: '已识别' }] } })
  const s = await f.service.command({ method: 'inspect' })
  assert.equal(s.state, 'stopped'); assert.equal(s.conversations[0].name, f.data.name)
  assert.equal(s.diagnostic.skipped, 1); assert.equal(f.decisions(), 0); assert.equal(f.data.sent.length, 0)
})

test('inspection refreshes old numeric names and sorts by actual message time, not check time or reversed insertion', async t => {
  const f = await fixture(t)
  let name = '200'
  const oldTime = '2026-11-01T00:00:00.000Z', newTime = '2026-12-04T05:00:00.000Z'
  f.browser.inspect = async () => ({ gate: 'ok', account: f.data.account,
    conversations: [{ key: 'new', name, unread: true }, { key: 'old', name: '旧会话', unread: false }, { key: 'empty', name: '空会话', unread: false }],
    threads: [{ key: 'new', messages: [{ ...buyer('new', '你好'), time: newTime }] }, { key: 'old', messages: [{ ...buyer('old'), time: oldTime }] }, { key: 'empty', messages: [] }], messages: [] })
  await f.service.command({ method: 'inspect' }); name = 'x***4'
  const s = await f.service.command({ method: 'inspect' })
  assert.deepEqual(s.conversations.map(c => c.key), ['new', 'old', 'empty'])
  assert.equal(s.conversations[0].name, 'x***4'); assert.equal(s.conversations[0].updatedAt, newTime)
  assert.equal(s.conversations[0].messages[0].text, '你好')
  f.browser.inspect = async () => ({ gate: 'structure', diagnostic: { checks: [{ label: '拉取会话列表', ok: false, detail: '响应码 400' }] } })
  const failed = await f.service.command({ method: 'inspect' })
  assert.match(failed.message, /本次未更新会话/); assert.equal(failed.conversations[0].name, 'x***4')
  assert.equal(f.decisions(), 0); assert.equal(f.data.sent.length, 0)
})
