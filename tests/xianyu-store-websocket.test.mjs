import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocketServer } from 'ws'
import { pack } from 'msgpackr'
import { createXianyuWebSocketAdapter } from '../desktop-dist/xianyu-store-websocket.mjs'
import { XianyuSocket } from '../desktop-dist/xianyu-store-socket.mjs'
import { parsePaidOrder, parseIncoming, decodeSync, xianyuIm } from '../desktop-dist/xianyu-store-protocol.mjs'
import { createStoreService } from '../desktop-dist/store-service.mjs'

const cid = 'conversation1@goofish'
const product = { itemId: '123', title: '地址', price: 1, floorPrice: 1, facts: '付款后提供地址', shipping: '无需物流', dispatch: '付款后发送', instructions: '', deliveryText: '十八街', enabled: true }
const paid = { orderId: '999', itemId: '123', buyerId: '200', sellerId: '100', orderStatus: 'WAIT_SELLER_SEND_GOODS', actualPaidFee: 100 }
const expected = { orderId: '999', itemId: '123', buyerId: '200', sellerId: '100' }
function payload(id, text, sender = '200', extra = {}) {
  return { '1': { '1': sender + '@goofish', '2': cid, '3': id, '5': Date.now(),
    '6': { '3': { '5': JSON.stringify({ contentType: 1, text: { text } }) } },
    '10': { senderUserId: sender, senderNick: '测试买家', reminderUrl: 'https://www.goofish.com/item?id=123', ...extra } } }
}
async function until(fn) { for (let i = 0; i < 400; i++) { if (await fn()) return; await delay(10) } throw new Error('timed out') }
async function fixture(t, options = {}) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(server, 'listening')
  const writes = [], requests = [], clients = new Set()
  let latest, calls = 0
  server.on('connection', ws => {
    clients.add(ws); latest = ws
    ws.on('close', () => clients.delete(ws))
    ws.on('message', bytes => {
      const request = JSON.parse(bytes.toString()); requests.push(request)
      if (!request.lwp) return
      // The real LWP gateway ignores malformed mids instead of rejecting them.
      if (!/^\d+ 0$/.test(request.headers?.mid ?? '')) return
      const responseHeaders = { mid: request.headers.mid.split(' ')[0] + ' 1' }
      if (request.lwp === xianyuIm.list && options.list400 && (options.list400 === 'always' || requests.filter(r => r.lwp === xianyuIm.list).length === 1)) {
        ws.send(JSON.stringify({ code: 400, headers: responseHeaders, body: {} })); return
      }
      if (request.lwp === options.failStage) {
        if (options.stageTimeout) return
        ws.send(JSON.stringify({ code: options.failCode ?? 401, headers: responseHeaders, body: { reason: 'TOKEN_INVALID', detail: 'secret-cookie=do-not-display' } })); return
      }
      let body = {}
      if (request.lwp === xianyuIm.list) body = { userConvs: [], hasMore: 0 }
      if (request.lwp === xianyuIm.send) {
        writes.push(request)
        if (options.timeout) return
        if (options.reject) { ws.send(JSON.stringify({ code: 403, headers: responseHeaders, body: {} })); return }
        const text = JSON.parse(Buffer.from(request.body[0].content.custom.data, 'base64').toString()).text.text
        const id = 'out' + writes.length
        if (options.echoOnly) { ws.send(JSON.stringify({ lwp: '/s/sync', headers: { mid: 'echo' + id }, body: { syncPushPackage: { data: [{ data: pack(payload(id, text, '100')).toString('base64') }] } } })); return }
        body = { messageId: id }
      }
      ws.send(JSON.stringify({ code: 200, headers: responseHeaders, body }))
    })
  })
  const page = {
    goto: async () => {}, bringToFront: async () => {}, isClosed: () => false,
    evaluate: async () => 'test browser',
    locator: () => ({ first: () => ({ innerText: async () => '测试卖家' }) }),
    context: () => ({ cookies: async () => [{ name: 'unb', value: '100' }, { name: '_m_h5_tk', value: 'secret_123' }],
      request: { post: async url => { calls++; return { json: async () => ({ ret: ['SUCCESS::调用成功'], data: url.includes('login.token') ? { accessToken: 'not-a-real-token' } : { ...paid, ...options.order } }), dispose: async () => {} } } } }),
  }
  const runtime = { connected: () => true, openLogin: async () => {}, withPage: async (_signal, callback) => callback(page) }
  const adapter = createXianyuWebSocketAdapter(runtime, { socketUrl: 'ws://127.0.0.1:' + server.address().port, requestTimeoutMs: 120 })
  t.after(async () => { for (const client of server.clients) client.terminate(); await new Promise(resolve => server.close(resolve)) })
  function push(raw) { latest.send(JSON.stringify({ lwp: '/s/sync', headers: { mid: 'push-' + Math.random() }, body: { syncPushPackage: { data: [{ data: pack(raw).toString('base64') }] } } })) }
  function syncNotice(type) { latest.send(JSON.stringify({ lwp: '/s/sync', headers: { mid: 'sync-notice' }, body: { syncExtraType: { type }, syncExtensionModel: {} } })) }
  return { adapter, server, writes, requests, push, syncNotice, calls: () => calls, disconnect: () => latest.terminate() }
}

test('sync cursor control notifications without chat data refresh state and do not stop the session', async t => {
  const f = await fixture(t)
  await f.adapter.session(AbortSignal.timeout(4000), async session => {
    await session.scan()
    for (const type of [1, 2]) {
      const before = f.requests.filter(r => r.lwp === '/r/SyncStatus/getState').length
      const wait = session.waitForChange(AbortSignal.timeout(1000), 1000)
      f.syncNotice(type); await wait
      const snapshot = await session.scan()
      assert.equal(snapshot.gate, 'ok')
      assert.equal(f.requests.filter(r => r.lwp === '/r/SyncStatus/getState').length, before + 1)
    }
    assert.equal(f.writes.length, 0)
  })
})

test('protocol distinguishes plain text, cards and stable IDs; MessagePack is decoded', () => {
  const raw = payload('m1', '你好')
  assert.equal(parseIncoming(decodeSync(pack(raw).toString('base64'))[0], '100').message.direction, 'buyer')
  raw['1']['6']['3']['5'] = JSON.stringify({ contentType: 2 })
  raw['1']['10'].reminderContent = '我已付款'
  assert.equal(parseIncoming(raw, '100').message.direction, 'system')
  raw['1']['3'] = undefined
  assert.equal(parseIncoming(raw, '100'), undefined)
})

test('payment requires seller, buyer, item, order, paid state and integer fen; never trusts a status title', () => {
  assert.equal(parsePaidOrder(paid, expected).amount, 1)
  for (const change of [{ sellerId: '900' }, { buyerId: '900' }, { itemId: '900' }, { orderId: '900' }, { orderStatus: '1' }, { orderStatus: '2' }, { actualPaidFee: '1.00' }, { actualPaidFee: undefined }, { refundStatus: '1' }, { orderStatus: undefined, statusTitle: '已付款' }]) assert.equal(parsePaidOrder({ ...paid, ...change }, expected), null)
})

test('read-only check authenticates and synchronizes without invoking message send', async t => {
  const f = await fixture(t)
  const snapshot = await f.adapter.inspect(AbortSignal.timeout(3000))
  assert.equal(snapshot.account, '100'); assert.equal(snapshot.gate, 'ok')
  assert.equal(f.writes.length, 0); assert.equal(f.adapter.connected(), false)
  const mids = f.requests.filter(r => r.lwp).map(r => r.headers.mid)
  assert.ok(mids.every(mid => /^\d+ 0$/.test(mid)))
  assert.equal(new Set(mids).size, mids.length)
  assert.deepEqual(f.requests.find(r => r.lwp === xianyuIm.list).body, [Number.MAX_SAFE_INTEGER, 20])
})

test('conversation list retries one transient 400 at the same cursor, without reauthenticating or sending', async t => {
  const f = await fixture(t, { list400: 'once' })
  const s = await f.adapter.inspect(AbortSignal.timeout(3000))
  assert.equal(s.gate, 'ok')
  const lists = f.requests.filter(r => r.lwp === xianyuIm.list)
  assert.equal(lists.length, 2); assert.deepEqual(lists[0].body, lists[1].body)
  assert.equal(f.requests.filter(r => r.lwp === '/reg').length, 1)
  assert.equal(f.writes.length, 0)
})

test('persistent conversation-list 400 remains a failure after one bounded retry', async t => {
  const f = await fixture(t, { list400: 'always' })
  const s = await f.adapter.inspect(AbortSignal.timeout(3000))
  assert.equal(s.gate, 'structure'); assert.match(s.diagnostic.checks.at(-1).detail, /400/)
  assert.equal(f.requests.filter(r => r.lwp === xianyuIm.list).length, 2)
  assert.equal(f.writes.length, 0)
})

test('inspection reports the exact rejected stage, safe code and successful preceding checks', async t => {
  for (const [path, label] of [['/reg', '注册消息认证 /reg'], ['/r/SyncStatus/getState', '读取同步状态 /getState'], ['/r/SyncStatus/ackDiff', '确认同步状态 /ackDiff'], [xianyuIm.list, '拉取会话列表']]) {
    const f = await fixture(t, { failStage: path })
    const s = await f.adapter.inspect(AbortSignal.timeout(3000))
    assert.equal(s.gate, 'structure')
    assert.equal(s.diagnostic.checks.at(-1).label, label)
    assert.equal(s.diagnostic.checks.at(-1).ok, false)
    assert.match(s.diagnostic.checks.at(-1).detail, /401.*TOKEN_INVALID/)
    assert.ok(s.diagnostic.checks.slice(0, -1).every(c => c.ok))
    assert.equal(JSON.stringify(s).includes('secret-cookie'), false)
    assert.equal(f.requests.filter(r => r.lwp === path).length, 1)
    assert.equal(f.writes.length, 0)
  }
})

test('authentication timeout retains stage and elapsed deadline instead of blaming network', async t => {
  const f = await fixture(t, { failStage: '/reg', stageTimeout: true })
  const s = await f.adapter.inspect(AbortSignal.timeout(3000))
  assert.match(s.diagnostic.checks.at(-1).label, /reg/)
  assert.match(s.diagnostic.checks.at(-1).detail, /超时.*120 ms/)
  assert.equal(f.requests.filter(r => r.lwp === '/reg').length, 1)
})

test('HTTP handshake rejection reports status without exposing response body', async t => {
  const server = createServer()
  server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const socket = new XianyuSocket(() => {}, () => {}, 300)
  try { await assert.rejects(socket.connect(AbortSignal.timeout(2000), 'ws://127.0.0.1:' + server.address().port), /HTTP 403/) }
  finally { socket.close() }
})

test('HTTP-like success code with explicit protocol rejection cannot authenticate', async t => {
  const f = await fixture(t, { failStage: '/reg', failCode: 200 })
  const s = await f.adapter.inspect(AbortSignal.timeout(3000))
  assert.equal(s.gate, 'structure'); assert.match(s.diagnostic.checks.at(-1).detail, /TOKEN_INVALID/)
  assert.equal(f.requests.some(r => r.lwp === '/r/SyncStatus/getState'), false)
})

test('failed read-only inspection reaches workspace status with diagnostic detail', async t => {
  const f = await fixture(t, { failStage: '/reg' })
  const profile = await mkdtemp(join(tmpdir(), 'store-diag-'))
  const service = createStoreService(profile, { adapter: f.adapter, decide: async () => { throw new Error('must not run') } })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  const s = await service.command({ method: 'inspect' })
  assert.equal(s.state, 'blocked'); assert.match(s.message, /401/)
  assert.equal(s.diagnostic.checks.at(-1).label, '注册消息认证 /reg')
  assert.equal(f.writes.length, 0)
})

test('push wakes processing, deduplicates messages and sends directly to exact conversation', async t => {
  const f = await fixture(t)
  await f.adapter.session(AbortSignal.timeout(4000), async session => {
    await session.scan()
    const wait = session.waitForChange(AbortSignal.timeout(1000), 15_000)
    f.push(payload('m1', '在吗')); await wait
    let snapshot = await session.scan(); assert.equal(snapshot.conversations[0].key, cid)
    f.push(payload('m1', '在吗')); await delay(20)
    const thread = await session.read(cid); assert.equal(thread.messages.length, 1)
    assert.equal(await session.send(thread, '在的', AbortSignal.timeout(1000)), 'confirmed')
    assert.equal(f.writes.length, 1)
    assert.equal(f.writes[0].body[0].cid, cid)
    assert.deepEqual(f.writes[0].body[1].actualReceivers, ['200@goofish', '100@goofish'])
    assert.equal((await session.read(cid)).messages.at(-1).text, '在的')
    f.push(payload('m2', '新问题')); await delay(20)
    assert.equal(await session.send(thread, '过时答案', AbortSignal.timeout(1000)), 'changed')
    assert.equal(f.writes.length, 1)
  })
})

test('server echo confirms sends when no RPC success response is provided', async t => {
  const f = await fixture(t, { echoOnly: true })
  await f.adapter.session(AbortSignal.timeout(3000), async session => {
    await session.scan(); f.push(payload('m1', '你好')); await delay(20)
    assert.equal(await session.send(await session.read(cid), '你好呀', AbortSignal.timeout(1000)), 'confirmed')
    assert.equal(f.writes.length, 1)
  })
})

test('uncertain or rejected sends are never automatically retried', async t => {
  for (const options of [{ timeout: true }, { reject: true }]) {
    const f = await fixture(t, options)
    await f.adapter.session(AbortSignal.timeout(3000), async session => {
      await session.scan(); f.push(payload('m1', '你好')); await delay(20)
      assert.equal(await session.send(await session.read(cid), '你好呀', AbortSignal.timeout(1000)), options.timeout ? 'uncertain' : 'changed')
      assert.equal(f.writes.length, 1)
    })
  }
})

test('connection recovery reauthenticates and synchronizes before sending again', async t => {
  const f = await fixture(t)
  await f.adapter.session(AbortSignal.timeout(3000), async session => {
    await session.scan(); f.disconnect(); await until(() => !f.adapter.connected())
    await session.scan(); assert.equal(f.adapter.connected(), true)
    assert.equal(f.requests.filter(r => r.lwp === '/reg').length, 2)
    assert.equal(f.writes.length, 0)
  })
})

test('store workflow: AI reply, verified fixed delivery once, impatience handoff and merchant reply', async t => {
  const f = await fixture(t)
  const profile = await mkdtemp(join(tmpdir(), 'store-ws-'))
  let decisions = 0, notifications = 0
  const service = createStoreService(profile, { adapter: f.adapter, decide: async () => { decisions++; return { action: 'reply', text: '在的，付款后会提供地址。', intent: 'question', basis: '商品交付说明' } }, onHandoff: () => notifications++ })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  const status = () => service.command({ method: 'status' })
  await service.command({ method: 'save', config: { products: [product], intervalSeconds: 15 } })
  await service.command({ method: 'start' }); await until(async () => (await status()).state === 'running')
  f.push(payload('q1', '在吗'))
  await until(async () => (await status()).records.some(r => r.action === 'reply' && r.status === 'confirmed'))
  assert.equal(decisions, 1)
  f.push(payload('pay1', '交易通知', '200', { reminderUrl: 'https://www.goofish.com/order-detail?orderId=999&itemId=123' }))
  await until(async () => (await status()).records.some(r => r.action === 'delivery' && r.status === 'confirmed'))
  assert.equal(f.writes.length, 2)
  f.push(payload('pay1', '交易通知', '200', { reminderUrl: 'https://www.goofish.com/order-detail?orderId=999&itemId=123' })); await delay(30)
  assert.equal(f.writes.length, 2)
  f.push(payload('angry', '别废话了转人工'))
  await until(async () => (await status()).conversations[0]?.mode === 'human')
  assert.equal(notifications, 1); assert.equal(f.writes.length, 2)
  await service.command({ method: 'send', key: cid, text: '我来帮你处理' })
  assert.equal(f.writes.length, 3)
  await service.command({ method: 'stop' }); assert.equal(f.adapter.connected(), false)
})

test('migration keeps delivery dedupe and disables rules when legacy sends remain uncertain', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'store-migration-'))
  await mkdir(join(profile, 'xianyu-store'))
  await writeFile(join(profile, 'xianyu-store/state.json'), JSON.stringify({ version: 1, config: { products: [product], intervalSeconds: 15 }, conversations: [], handled: {}, deliveryOrderIds: ['999'], records: [{ id: 'old', at: new Date().toISOString(), action: 'reply', status: 'uncertain', text: '旧回复' }] }))
  const service = createStoreService(profile, { adapter: { platform: 'xianyu', transport: 'websocket', connected: () => false }, decide: async () => {} })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  const s = await service.command({ method: 'status' }); assert.equal(s.config.products[0].enabled, false)
  await assert.rejects(service.command({ method: 'start' }), /商品/)
})
