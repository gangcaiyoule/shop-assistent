import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { suningProductUrl } from '../desktop-dist/research-suning.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { SUNING_PROFILE_ID } from '../desktop-dist/research-playwright.mjs'
import { ResearchError } from '../desktop-dist/research-runtime.mjs'

const productUrl = 'https://product.suning.com/0000000000/11949597130.html'
const search = { action: 'search', sources: ['suning'], kind: 'product', query: '商用制冰机' }
const signal = () => new AbortController().signal
async function fixture(t, run = async () => { throw new Error('OpenCLI unavailable') }) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-suning-service-'))
  t.after(async () => { assert.equal(dirname(directory), resolve(tmpdir())); await rm(directory, { recursive: true, force: true }) })
  let opened = 0, closed = 0, disposed = 0
  const browser = {
    connected: () => opened > closed,
    openLogin: async () => { opened++ }, disconnect: async () => { closed++ }, dispose: async () => { disposed++ },
    withPage: async () => { throw new ResearchError('NEED_LOGIN', '苏宁需要本人登录。') },
  }
  const service = createResearchService(directory, { run, browser, searchInterval: 0 })
  return { service, directory, browser, counts: () => ({ opened, closed, disposed }) }
}

test('Suning URLs preserve vendor leading zeros, canonicalize tracking, and reject arbitrary origins', () => {
  assert.equal(suningProductUrl(productUrl + '?ticket=secret#reviews'), productUrl)
  assert.equal(suningProductUrl('https://product.suning.com/0071234567/861229179.html'), 'https://product.suning.com/0071234567/861229179.html')
  for (const url of ['http://product.suning.com/0000000000/1.html', 'https://product.suning.com.evil.example/0000000000/1.html', 'https://user:pass@product.suning.com/0000000000/1.html', 'https://product.suning.com:444/0000000000/1.html', 'https://product.suning.com/0/1.html', 'https://product.suning.com/0000000000/1.html/checkout', 'file:///private']) assert.throws(() => suningProductUrl(url), { code: 'BAD_INPUT' })
})

test('local sources never probe OpenCLI or launch Chrome, and describe Suning as product/Playwright', async (t) => {
  let calls = 0
  const { service, counts } = await fixture(t, async () => { calls++; throw Error() })
  const result = await service.execute({ action: 'sources' }, signal())
  const channel = result.channels.find((row) => row.source === 'suning')
  assert.deepEqual(channel.kinds, ['product'])
  assert.equal(channel.backend, 'playwright')
  assert.equal(channel.implemented, true)
  assert.equal(calls, 0)
  assert.equal(counts().opened, 0)
})

test('Suning login, status and prepare work when OpenCLI is broken, without starting its daemon', async (t) => {
  let cliCalls = 0
  const { service, counts } = await fixture(t, async () => { cliCalls++; throw Error() })
  const state = await service.command({ method: 'login', source: 'suning' })
  assert.equal(state.channels.find((row) => row.source === 'suning').profileId, SUNING_PROFILE_ID)
  assert.equal(counts().opened, 1)
  assert.equal(state.daemonRunning, false)
  assert.match(state.connectionMessage, /独立连接/)
  await service.command({ method: 'prepare', source: 'suning' })
  assert.equal(counts().opened, 1)
  assert.equal(cliCalls, 2, 'metadata only; no prepare or platform command')
  await assert.rejects(service.command({ method: 'bind', source: 'suning', profileId: 'opencli-profile' }), { code: 'BAD_INPUT' })
})

test('disabling networking never starts Suning; login failure is isolated and requires explicit recovery', async (t) => {
  const { service, browser, counts } = await fixture(t)
  let queries = 0
  browser.withPage = async () => { queries++; throw new ResearchError('NEED_LOGIN', '苏宁需要本人登录。') }
  assert.equal((await service.execute(search, signal(), false)).sourceResults[0].error.code, 'NETWORK_DISABLED')
  assert.equal(counts().opened, 0)
  assert.equal((await service.execute(search, signal())).sourceResults[0].error.code, 'NEED_SETUP')
  await service.command({ method: 'login', source: 'suning' })
  assert.equal((await service.execute(search, signal())).sourceResults[0].error.code, 'NEED_LOGIN')
  assert.equal((await service.execute(search, signal())).sourceResults[0].error.code, 'NEED_LOGIN')
  assert.equal(queries, 1)
  await service.command({ method: 'login', source: 'suning' })
  await service.execute(search, signal())
  assert.equal(queries, 2)
})

test('Suning cooldown persists across restart and login, and disconnect leaves other bindings intact', async (t) => {
  const { service, directory, browser } = await fixture(t, async () => ({ daemonRunning: true, profiles: [{ contextId: 'xhs', connected: true }] }))
  await service.command({ method: 'bind', source: 'jd', profileId: 'xhs' })
  await service.command({ method: 'login', source: 'suning' })
  browser.withPage = async () => { throw new ResearchError('RATE_LIMITED', '苏宁限流') }
  const limited = await service.execute(search, signal())
  assert.equal(limited.sourceResults[0].error.code, 'RATE_LIMITED')
  assert.ok(limited.sourceResults[0].error.retryAfter)
  await service.command({ method: 'login', source: 'suning' })
  assert.equal((await service.execute(search, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  const restarted = createResearchService(directory, { browser })
  assert.equal((await restarted.execute(search, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  await service.command({ method: 'disconnect', source: 'suning' })
  const saved = JSON.parse(await readFile(join(directory, 'research', 'connection.json'), 'utf8'))
  assert.equal(saved.channels.jd.profileId, 'xhs')
  assert.equal(saved.channels.suning.profileId, undefined)
  assert.ok(saved.channels.suning.retryAfter)
})

test('unsupported filters and cross-channel targets fail before browser access; service disposes owned runtime', async (t) => {
  const { service, counts } = await fixture(t)
  for (const input of [{ ...search, sort: 'latest' }, { ...search, publishTime: 'week' }, { ...search, withReplies: true }]) assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  assert.equal((await service.execute({ ...search, kind: 'note' }, signal())).sourceResults[0].error.code, 'UNSUPPORTED')
  assert.equal((await service.execute({ action: 'read', sources: ['suning'], kind: 'product', target: 'https://item.jd.com/123.html' }, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  await service.dispose()
  assert.equal(counts().disposed, 1)
})
