import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createStoreService } from '../desktop-dist/store-service.mjs'

const product = { itemId: '123', title: '卖家 A 商品', enabled: true, price: 1, floorPrice: 1, facts: '测试', shipping: '无', dispatch: '立即', instructions: '', deliveryText: 'A 的交付内容' }
const rule = { products: [product], intervalSeconds: 15 }
const base = account => ({ version: 1, account, config: rule, conversations: [{ key: 'shared', name: 'A 的买家', itemId: '123', unread: false, mode: 'human', reason: '店主已接手。', updatedAt: '2026-12-04T05:00:00Z', messages: [] }], records: [{ id: 'r1', at: '2026-12-04T05:00:00Z', conversationKey: 'shared', action: 'delivery', status: 'uncertain', text: 'A 的交付内容' }], handled: { shared: ['message-A', 'order-999'] }, deliveryOrderIds: ['999'] })
async function fixture(t, options = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'store-sellers-'))
  const directory = join(profile, 'managed-stores/xianyu'), legacy = join(directory, 'state.json')
  await mkdir(directory, { recursive: true }); await writeFile(legacy, JSON.stringify(base('100')))
  let identity = '100', gate = 'ok', sends = 0, decisions = 0, hook
  const snapshot = () => ({ gate, account: identity, conversations: [{ key: 'shared', name: identity + ' 的买家', unread: true, active: false }], threads: [{ key: 'shared', name: identity + ' 的买家', account: identity, peerId: '300', itemId: '123', signature: 'sig', messages: [{ key: 'm1', direction: 'buyer', text: '你好', time: '2026-12-04T05:10:00Z' }] }], messages: [], draft: '', signature: '' })
  const adapter = { platform: 'xianyu', transport: 'websocket', connected: () => false, open: async () => {},
    identify: async () => ({ account: identity, name: '卖家 ' + identity }),
    inspect: async () => { await hook?.(); return snapshot() },
    session: async (signal, task) => task({ scan: async () => snapshot(), read: async () => snapshot().threads[0], send: async () => { sends++; return 'confirmed' }, show: async () => {}, waitForChange: async signal => { await delay(30, undefined, { signal }) } }),
  }
  const make = () => createStoreService(profile, { adapter, decide: async (...args) => { decisions++; if (options.decide) return options.decide(...args); return { action: 'reply', text: '在的', intent: 'question', basis: '测试' } } })
  const service = make()
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  const file = id => join(directory, 'accounts', createHash('sha256').update(id).digest('hex'), 'state.json')
  return { service, make, profile, legacy, directory, file, adapter, switchLogin: id => { identity = id }, setGate: value => { gate = value }, setHook: value => { hook = value }, counts: () => ({ sends, decisions }) }
}

test('migration preserves legacy bytes and all account journals; restart loads the active seller', async t => {
  const f = await fixture(t), before = await readFile(f.legacy, 'utf8')
  const s = await f.service.command({ method: 'status' })
  assert.equal(s.account, '100'); assert.equal(s.conversations[0].mode, 'human')
  assert.equal(await readFile(f.legacy, 'utf8'), before)
  assert.deepEqual(JSON.parse(await readFile(f.file('100'), 'utf8')).deliveryOrderIds, ['999'])
  assert.equal(JSON.parse(await readFile(join(f.directory, 'active-seller.json'), 'utf8')).account, '100')
  const restarted = f.make(); try { assert.equal((await restarted.command({ method: 'status' })).account, '100') } finally { await restarted.dispose() }
})

test('explicit switch isolates same conversation IDs, restores original journals and never starts automation', async t => {
  const f = await fixture(t)
  await f.service.command({ method: 'status' }); f.switchLogin('200')
  const detected = await f.service.command({ method: 'inspect' })
  assert.equal(detected.account, '100'); assert.equal(detected.sellerCandidate.account, '200'); assert.equal(detected.sellerCandidate.hasSavedData, false)
  assert.equal(detected.conversations[0].name, 'A 的买家')
  const s = await f.service.command({ method: 'switchSeller', account: '200', config: { ...rule, products: [{ ...product, title: '复制当前未保存的表单' }] } })
  assert.equal(s.account, '200'); assert.equal(s.accountName, '卖家 200'); assert.equal(s.state, 'stopped'); assert.equal(s.sellerCandidate, undefined)
  assert.equal(s.config.products[0].title, '复制当前未保存的表单'); assert.equal(s.config.products[0].enabled, false)
  assert.equal(s.conversations[0].mode, 'auto'); assert.equal(s.conversations[0].name, '200 的买家'); assert.deepEqual(s.records, [])
  const b = JSON.parse(await readFile(f.file('200'), 'utf8'))
  assert.deepEqual(b.handled, {}); assert.deepEqual(b.deliveryOrderIds, [])
  await f.service.command({ method: 'save', config: { products: [{ ...product, title: 'B 独立规则', deliveryText: 'B 秘密' }], intervalSeconds: 30 } })
  f.switchLogin('100'); const aCandidate = await f.service.command({ method: 'detectSeller' })
  assert.equal(aCandidate.sellerCandidate.hasSavedData, true)
  await assert.rejects(f.service.command({ method: 'switchSeller', account: '100', config: rule }), /不能.*覆盖/)
  const a = await f.service.command({ method: 'switchSeller', account: '100' })
  assert.equal(a.config.products[0].title, '卖家 A 商品'); assert.equal(a.conversations[0].mode, 'human'); assert.equal(a.records[0].status, 'uncertain')
  const storedA = JSON.parse(await readFile(f.file('100'), 'utf8'))
  assert.deepEqual(storedA.handled.shared, ['message-A', 'order-999']); assert.deepEqual(storedA.deliveryOrderIds, ['999'])
  f.switchLogin('200'); await f.service.command({ method: 'detectSeller' })
  const back = await f.service.command({ method: 'switchSeller', account: '200' })
  assert.equal(back.config.products[0].deliveryText, 'B 秘密'); assert.equal(back.state, 'stopped')
  assert.deepEqual(f.counts(), { sends: 0, decisions: 0 })
})

test('new seller starts with empty rules unless copying was explicitly requested', async t => {
  const f = await fixture(t); await f.service.command({ method: 'status' }); f.switchLogin('200')
  await f.service.command({ method: 'detectSeller' })
  const s = await f.service.command({ method: 'switchSeller', account: '200' })
  assert.deepEqual(s.config.products, []); assert.equal(s.state, 'stopped')
  await assert.rejects(f.service.command({ method: 'start' }), /商品/)
})

test('stale confirmation, failed checks and corrupt target never replace the active seller', async t => {
  const f = await fixture(t); await f.service.command({ method: 'status' }); f.switchLogin('200')
  await assert.rejects(f.service.command({ method: 'switchSeller', account: '200' }), /先识别/)
  await f.service.command({ method: 'detectSeller' }); f.switchLogin('300')
  await assert.rejects(f.service.command({ method: 'switchSeller', account: '200' }), /账号已变化/)
  f.switchLogin('200'); await f.service.command({ method: 'detectSeller' }); f.setGate('structure')
  await assert.rejects(f.service.command({ method: 'switchSeller', account: '200' }), /检查未通过/)
  assert.equal((await f.service.command({ method: 'status' })).account, '100')
  f.setGate('ok'); await mkdir(dirname(f.file('200')), { recursive: true }); await writeFile(f.file('200'), '{broken')
  await assert.rejects(f.service.command({ method: 'detectSeller' }), /资料无法读取/)
  assert.equal(await readFile(f.file('200'), 'utf8'), '{broken')
  assert.equal(JSON.parse(await readFile(join(f.directory, 'active-seller.json'), 'utf8')).account, '100')
})

test('stop cancels a switch waiting for read-only verification, preserving original seller', async t => {
  const f = await fixture(t); await f.service.command({ method: 'status' }); f.switchLogin('200'); await f.service.command({ method: 'detectSeller' })
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  f.setHook(() => new Promise(resolve => { release = resolve; entered() }))
  const switching = f.service.command({ method: 'switchSeller', account: '200' })
  await started; const stopping = f.service.command({ method: 'stop' }); release()
  await switching; const s = await stopping
  assert.equal(s.account, '100'); assert.equal(s.state, 'stopped'); assert.deepEqual(f.counts(), { sends: 0, decisions: 0 })
})

test('start with a different browser seller remains blocked and offers explicit switch', async t => {
  const f = await fixture(t); await f.service.command({ method: 'status' }); f.switchLogin('200')
  const s = await f.service.command({ method: 'start' })
  assert.equal(s.state, 'blocked'); assert.equal(s.account, '100'); assert.equal(s.sellerCandidate.account, '200')
  assert.deepEqual(f.counts(), { sends: 0, decisions: 0 })
})

test('detecting another seller aborts an in-flight AI decision before it can send', async t => {
  let entered
  const deciding = new Promise(resolve => { entered = resolve })
  const f = await fixture(t, { decide: (_product, _thread, signal) => {
    entered()
    return new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }) })
  } })
  const raw = base('100'); raw.conversations = []; raw.records = []; raw.handled = {}; raw.deliveryOrderIds = []
  await writeFile(f.legacy, JSON.stringify(raw))
  await f.service.command({ method: 'start' }); await deciding
  f.switchLogin('200')
  const s = await f.service.command({ method: 'detectSeller' })
  assert.equal(s.account, '100'); assert.equal(s.sellerCandidate.account, '200'); assert.equal(s.state, 'blocked')
  assert.equal(f.counts().sends, 0)
})

test('missing active seller file fails closed and never falls back to another seller', async t => {
  const f = await fixture(t); await f.service.command({ method: 'status' }); await f.service.dispose()
  await rm(f.file('100'))
  const restarted = f.make()
  try { await assert.rejects(restarted.command({ method: 'status' }), /托管资料无法读取/) }
  finally { await restarted.dispose() }
  assert.equal(JSON.parse(await readFile(join(f.directory, 'active-seller.json'), 'utf8')).account, '100')
})
