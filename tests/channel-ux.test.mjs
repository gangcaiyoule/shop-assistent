import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { createResearchTool } from '../desktop-dist/research-tools.mjs'
import { ResearchError } from '../desktop-dist/research-runtime.mjs'
import { channelResponseText } from '../desktop-dist/channel-recovery.mjs'
import { fakeXhs, xhsFeeds } from './xhs-fixture.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'

const search = { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '咖啡机' }
const signal = () => new AbortController().signal
const rows = [{ title: '咖啡机体验', url: 'https://www.xiaohongshu.com/explore/note?xsec_token=secret' }]
test('opening a saved but offline browser bypasses the broken bridge and preserves binding', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'channel-offline-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  let online = true
  let stale = false
  let metadataBroken = false
  const opened = [], browserCalls = []
  const service = createResearchService(profile, {
    run: async (args, options) => {
      if (args[0] === 'profile') {
        if (metadataBroken) throw new Error('bridge unavailable')
        return { daemonRunning: true, daemonStale: stale, profiles: [{ contextId: 'old-browser', connected: online }] }
      }
      browserCalls.push({ args, options }); return {}
    },
    openBrowser: async (...args) => { opened.push(args) },
  })
  await service.command({ method: 'bind', source: 'jd', profileId: 'old-browser' })
  online = false
  const result = await service.command({ method: 'login', source: 'jd' })
  assert.equal(opened.length, 1)
  assert.equal(result.channels.find((channel) => channel.source === 'jd').profileId, 'old-browser')
  assert.match(result.channels.find((channel) => channel.source === 'jd').message, /已打开专用浏览器/)
  assert.equal(browserCalls.length, 0)
  stale = true
  await service.command({ method: 'login', source: 'jd' })
  metadataBroken = true
  await service.command({ method: 'login', source: 'jd' })
  assert.equal(opened.length, 3, 'stale or unreachable bridge must not prevent opening Chrome')
  metadataBroken = false; stale = false; online = true
  await service.command({ method: 'login', source: 'jd' })
  assert.equal(opened.length, 3, 'online binding opens through that browser, not a different profile')
  assert.equal(browserCalls[0].options.profileId, 'old-browser')
})
async function fixture(t, responder) {
  const profile = await mkdtemp(join(tmpdir(), 'channel-ux-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const calls = []
  const run = async (args, options) => {
    calls.push({ args, options })
    if (args[0] === 'profile') return { daemonRunning: true, profiles: [{ contextId: 'bound-browser', connected: true }] }
    return responder(args, options)
  }
  const xhs = fakeXhs(async (name,args,signal) => { await responder(['xiaohongshu', name, args.keyword], {signal}); return xhsFeeds() }, {check: async () => { const result = await run(['browser', 'eval'], {profileId:'bound-browser'}); return result === 'ready' ? 'ready' : 'unknown' }})
  const service = createResearchService(profile, { run, xhs, prepare: async () => {}, searchInterval: 0 })
  await service.status()
  return { service, calls, profile, run, xhs }
}

test('a real auth check clears the stale login gate and uses only the bound browser', async (t) => {
  let loggedIn = false
  const { service, calls, profile, run, xhs } = await fixture(t, async (args) => {
    if (args.includes('eval')) return 'ready'
    if (args[0] === 'browser') return {}
    if (!loggedIn) throw new ResearchError('NEED_LOGIN', '需要登录')
    return rows
  })
  assert.equal((await service.execute(search, signal())).status, 'failed')
  loggedIn = true
  assert.equal((await service.execute(search, signal())).status, 'failed', 'the previous gate remains until a check/login action')
  const status = await service.command({ method: 'check', source: 'xiaohongshu' })
  assert.equal(status.channels.find((channel) => channel.source === 'xiaohongshu').state, 'ready')
  assert.equal((await service.execute(search, signal())).status, 'success')
  assert.ok(calls.filter((call) => call.args[0] === 'browser').every((call) => call.options.profileId === 'bound-browser'))
  assert.ok(calls.some((call) => call.args.includes('eval')))
  const restarted = createResearchService(profile, { run, xhs })
  const saved = (await restarted.status()).channels.find((channel) => channel.source === 'xiaohongshu')
  assert.ok(saved.lastSuccessAt)
  assert.equal(saved.state, 'unknown', 'last success is history, not proof of current authentication')
})

test('a timeout or malformed probe never claims login success and releases the browser queue', async (t) => {
  const { service } = await fixture(t, async (args) => {
    if (args.includes('eval')) throw new Error('timeout')
    return {}
  })
  const status = await service.command({ method: 'check', source: 'xiaohongshu' })
  const channel = status.channels.find((channel) => channel.source === 'xiaohongshu')
  assert.equal(channel.state, 'unknown')
  assert.match(channel.message, /无法确认/)
  await service.command({ method: 'disconnect' })
})

test('auth checks queue behind in-flight research and do not steal its session', async (t) => {
  let finish
  let started
  const begin = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { finish = resolve })
  let probing = false
  const { service } = await fixture(t, async (args) => {
    if (args[0] === 'xiaohongshu') { started(); await gate; return rows }
    if (args.includes('eval')) { probing = true; return 'ready' }
    return {}
  })
  const research = service.execute(search, signal())
  await begin
  const check = service.command({ method: 'check', source: 'xiaohongshu' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(probing, false)
  await assert.rejects(service.command({ method: 'disconnect' }), /正在调研/)
  finish()
  await research
  await check
  assert.equal(probing, true)
})

test('auth failure creates one nonblocking card per channel, preserves parameters and redacts URL tokens', async () => {
  const events = []
  const service = { async execute() { return { action: 'read', status: 'failed', sourceResults: [{ source: 'xiaohongshu', status: 'failed', items: [], error: { code: 'NEED_LOGIN', message: '请登录' } }] } } }
  const tool = createResearchTool(service, signal(), (event) => events.push(event), true)
  const input = { action: 'read', sources: ['xiaohongshu'], kind: 'note', target: 'https://www.xiaohongshu.com/explore/note?xsec_token=secret' }
  const first = await tool.handler(input, {})
  await tool.handler(input, {})
  const cards = events.filter((event) => event.type === 'channel_recovery')
  assert.equal(cards.length, 2)
  assert.equal(cards[0].card.id, cards[1].card.id)
  assert.doesNotMatch(JSON.stringify(cards), /secret/)
  assert.match(first.content[0].text, /不要等待或反复重试/)
  const turn = { question: '', answer: '', tools: [], finished: false }
  for (const event of cards) applyEvent(turn, event)
  applyEvent(turn, { type: 'assistant_delta', text: '继续其他已允许的来源。' })
  assert.equal(turn.channelRecoveries.length, 1)
  assert.match(turn.answer, /继续/)
})

test('channel replies distinguish unknown from ready, preserve source restrictions, and stay within steering limits', () => {
  const card = { source: 'bilibili', state: 'unknown', message: '暂时无法确认登录。', request: { action: 'search', query: '中'.repeat(200), target: 'x'.repeat(180) } }
  const text = channelResponseText(card, 'check', '补'.repeat(300))
  assert.ok(Array.from(text).length <= 1000)
  assert.match(text, /暂时无法确认/)
  assert.match(text, /只允许该渠道时不可用其他来源替代/)
  assert.match(channelResponseText(card, 'skip', ''), /不要再查询该渠道/)
})
