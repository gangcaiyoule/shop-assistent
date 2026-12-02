import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { xianyuProductUrl } from '../desktop-dist/research-xianyu.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { ResearchError } from '../desktop-dist/research-runtime.mjs'

const input = { action: 'search', sources: ['xianyu'], kind: 'product', query: '商用制冰机' }
const signal = () => new AbortController().signal
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-xianyu-service-'))
  t.after(async () => { assert.equal(dirname(directory), resolve(tmpdir())); await rm(directory, { recursive: true, force: true }) })
  const counts = { xianyu: 0, suning: 0, closed: 0, queries: 0, disposed: 0 }
  const browser = { connected: () => false, openLogin: async () => { counts.suning++ }, disconnect: async () => {}, dispose: async () => {}, withPage: async () => { throw Error('Suning must not execute') } }
  const xianyuBrowser = { connected: () => false, openLogin: async () => { counts.xianyu++ }, disconnect: async () => { counts.closed++ }, dispose: async () => { counts.disposed++ }, withPage: async () => { counts.queries++; throw new ResearchError('NEED_LOGIN', '闲鱼需要本人登录。') } }
  const service = createResearchService(directory, { browser, xianyuBrowser, searchInterval: 0, run: async () => { throw Error('OpenCLI unavailable') } })
  return { service, directory, counts, xianyuBrowser }
}

test('Xianyu canonical links preserve item identity and reject credential, duplicate-id and cross-platform targets', () => {
  assert.equal(xianyuProductUrl('https://goofish.com/item?id=123&spm=tracking#detail'), 'https://www.goofish.com/item?id=123')
  for (const url of ['https://www.goofish.com/item?id=1&id=2', 'https://www.goofish.com/item?id=x', 'https://www.goofish.com/item?id=', 'https://www.goofish.com/item/1', 'http://www.goofish.com/item?id=1', 'https://www.goofish.com.evil.example/item?id=1', 'https://name:secret@www.goofish.com/item?id=1', 'https://www.goofish.com:444/item?id=1', 'https://item.jd.com/1.html']) assert.throws(() => xianyuProductUrl(url), { code: 'BAD_INPUT' })
})

test('Xianyu uses an independent browser, exposes only supported capabilities and persists only its binding', async (t) => {
  const { service, directory, counts } = await fixture(t)
  const sources = await service.execute({ action: 'sources' }, signal())
  assert.equal(counts.xianyu, 0)
  assert.deepEqual(sources.channels.find(row => row.source === 'xianyu').actions, ['search', 'read'])
  const state = await service.command({ method: 'login', source: 'xianyu' })
  assert.equal(state.channels.find(row => row.source === 'xianyu').profileId, 'playwright-xianyu')
  assert.equal(counts.xianyu, 1)
  assert.equal(counts.suning, 0)
  const saved = JSON.parse(await readFile(join(directory, 'research', 'connection.json'), 'utf8'))
  assert.equal(saved.channels.xianyu.profileId, 'playwright-xianyu')
  assert.equal(saved.channels.suning.profileId, undefined)
  await assert.rejects(service.command({ method: 'bind', source: 'xianyu', profileId: 'external' }), { code: 'BAD_INPUT' })
  await service.command({ method: 'disconnect', source: 'xianyu' })
  assert.equal(counts.closed, 1)
  await service.dispose()
  assert.equal(counts.disposed, 1)
})

test('login, blocked and cooldown states stop repeated requests and survive unrelated source failures', async (t) => {
  const { service, counts, xianyuBrowser } = await fixture(t)
  assert.equal((await service.execute(input, signal(), false)).sourceResults[0].error.code, 'NETWORK_DISABLED')
  assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'NEED_SETUP')
  await service.command({ method: 'login', source: 'xianyu' })
  assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'NEED_LOGIN')
  await service.execute(input, signal())
  assert.equal(counts.queries, 1)
  await service.command({ method: 'login', source: 'xianyu' })
  xianyuBrowser.withPage = async () => { throw new ResearchError('RATE_LIMITED', '限流') }
  const result = await service.execute({ ...input, sources: ['taobao', 'xianyu'] }, signal())
  assert.equal(result.sourceResults[0].error.code, 'UNSUPPORTED')
  assert.equal(result.sourceResults[1].error.code, 'RATE_LIMITED')
  assert.ok(result.sourceResults[1].error.retryAfter)
  await service.command({ method: 'login', source: 'xianyu' })
  assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
})

test('unsupported actions, filters and foreign targets fail without browser access', async (t) => {
  const { service, counts } = await fixture(t)
  for (const patch of [{ action: 'comments' }, { kind: 'note' }]) assert.equal((await service.execute({ ...input, ...patch }, signal())).sourceResults[0].error.code, 'UNSUPPORTED')
  for (const patch of [{ sort: 'latest' }, { publishTime: 'week' }, { withReplies: true }, { action: 'read', target: 'https://item.jd.com/1.html' }]) assert.equal((await service.execute({ ...input, ...patch }, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  assert.equal(counts.queries, 0)
})
