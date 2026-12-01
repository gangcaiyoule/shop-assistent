import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { bilibiliVideoUrl, researchBilibili } from '../desktop-dist/research-bilibili.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { cliError, ResearchError } from '../desktop-dist/research-runtime.mjs'

const id = 'BV1GJ411x7h7'
const url = 'https://www.bilibili.com/video/' + id
const input = { action: 'search', sources: ['bilibili'], kind: 'video', query: '咖啡机' }
const signal = () => new AbortController().signal
const nav = { code: 0, data: { wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png' } } }
const searchRow = { bvid: id, title: '<em class="keyword">咖啡机</em>评测', author: '测试UP', pubdate: 1700000000, duration: '12:34', play: 123, like: 8, description: '搜索摘要', cookie: 'PRIVATE_COOKIE' }
const fields = (bvid = id, part = 1) => Object.entries({ bvid, title: '设备评测', description: '真实简介', author: '测试UP (mid: 1)', pubdate_ts: '1700000000', duration_sec: '600', view: '123', like: '8', page: String(part), parts: '3', cookie: 'PRIVATE_COOKIE' }).map(([field, value]) => ({ field, value }))
const subtitles = Array.from({ length: 55 }, (_, i) => ({ index: i + 1, from: i + '.00s', to: i + '.90s', content: '字幕片段' + i, language: 'ai-zh', track_type: 'ai', cookie: 'PRIVATE_COOKIE' }))

async function fixture(t, responder = async (args) => args[0] === 'bilibili' ? fields() : { httpStatus: 200, payload: { code: 0, data: { result: [searchRow] } } }, navResponse = nav) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-bilibili-'))
  t.after(async () => { assert.equal(dirname(directory), resolve(tmpdir())); await rm(directory, { recursive: true, force: true }) })
  const calls = []
  const run = async (args, options) => {
    calls.push({ args, options })
    if (args[0] === 'profile') return { daemonRunning: true, profiles: [{ contextId: 'browser-b', connected: true }] }
    if (args.includes('open') || args.includes('close')) return {}
    if (args.includes('eval') && args.at(-1).includes('/x/web-interface/nav')) return navResponse
    return responder(args, options)
  }
  const service = createResearchService(directory, { run, searchInterval: 0 })
  await service.command({ method: 'bind', source: 'bilibili', profileId: 'browser-b' })
  calls.length = 0
  return { service, calls, run, directory }
}

test('Bilibili links validate host and BV identity, preserve part and remove tracking', () => {
  assert.equal(bilibiliVideoUrl(id), url)
  assert.equal(bilibiliVideoUrl(url + '?p=2&token=PRIVATE#x'), url + '?p=2')
  for (const v of ['http://www.bilibili.com/video/' + id, 'https://www.bilibili.com.evil.test/video/' + id, 'https://user:pass@www.bilibili.com/video/' + id, url + '?p=0', url + '?p=1001', 'https://b23.tv/abc', 'https://127.0.0.1/' + id, 'file:///tmp/' + id, url + '/purchase']) assert.throws(() => bilibiliVideoUrl(v), { code: 'BAD_INPUT' })
})

test('sources declares Bilibili without probing the browser', async (t) => {
  const { service, calls } = await fixture(t)
  const result = await service.execute({ action: 'sources' }, signal(), false)
  const channel = result.channels.find(c => c.source === 'bilibili')
  assert.deepEqual(channel.kinds, ['video'])
  assert.deepEqual(channel.actions, ['search', 'read', 'comments', 'subtitle'])
  assert.equal(channel.backend, 'opencli')
  assert.equal(calls.length, 0)
})

test('search signs request, pins profile, normalizes metadata and keeps credentials out', async (t) => {
  const { service, calls } = await fixture(t)
  const result = await service.execute(input, signal())
  assert.equal(result.status, 'success')
  const item = result.sourceResults[0].items[0]
  assert.equal(item.title, '咖啡机评测')
  assert.equal(item.durationSeconds, 754)
  assert.equal(item.likes, 8)
  assert.equal(item.publishedAt, '2023-11-14T22:13:20.000Z')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COOKIE|w_rid|wbi_img/)
  const request = calls.find(c => c.args.includes('eval') && c.args.at(-1).includes('/wbi/search/type'))
  assert.match(request.args.at(-1), /w_rid=/)
  assert.equal(request.options.profileId, 'browser-b')
  assert.equal(calls.at(-1).args.at(-1), 'close')
  const read = await service.execute({ action: 'read', sources: ['bilibili'], kind: 'video', target: item.refId }, signal())
  assert.equal(read.status, 'success')
  assert.equal(read.sourceResults[0].items[0].text, '真实简介')
  assert.match(read.sourceResults[0].warnings.join(), /尚未读取字幕/)
})

test('API errors never turn into an empty search; confirmed empty result remains successful', async (t) => {
  for (const [code, expected] of [[-352, 'PLATFORM_BLOCKED'], [-101, 'NEED_LOGIN'], [-403, 'UPSTREAM_BROKEN'], [-404, 'NOT_FOUND']]) {
    const { service } = await fixture(t, async () => ({ httpStatus: 200, payload: { code, message: 'request failed' } }))
    const result = await service.execute(input, signal())
    assert.equal(result.sourceResults[0].error.code, expected)
  }
  const { service } = await fixture(t, async () => ({ httpStatus: 200, payload: { code: 0, data: { result: [] } } }))
  const result = await service.execute(input, signal())
  assert.equal(result.status, 'success')
  assert.equal(result.sourceResults[0].returnedCount, 0)
})

test('rate limit survives restart and blocks requests without affecting other channels', async (t) => {
  const { service, calls, directory, run } = await fixture(t, async () => ({ httpStatus: 429, payload: {} }))
  assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  calls.length = 0
  const restarted = createResearchService(directory, { run, searchInterval: 0 })
  const result = await restarted.execute(input, signal())
  assert.equal(result.sourceResults[0].error.code, 'RATE_LIMITED')
  assert.ok(result.sourceResults[0].error.retryAfter)
  assert.equal(calls.length, 0)
  const partial = await service.execute({ ...input, sources: ['bilibili', 'taobao'] }, signal())
  assert.equal(partial.sourceResults[1].error.code, 'UNSUPPORTED')
})

test('detail preserves explicit part and rejects a mismatched returned BV id', async (t) => {
  const { service, calls } = await fixture(t, async (args) => fields(id, Number(args[args.indexOf('--page') + 1])))
  const result = await service.execute({ action: 'read', sources: ['bilibili'], kind: 'video', target: url + '?p=2' }, signal())
  assert.equal(result.sourceResults[0].items[0].part, 2)
  assert.equal(result.sourceResults[0].items[0].url, url + '?p=2')
  assert.equal(calls.find(c => c.args[0] === 'bilibili').args[1], 'video')
  const bad = await fixture(t, async () => fields('BV1xx411c7mD'))
  assert.equal((await bad.service.execute({ action: 'read', sources: ['bilibili'], kind: 'video', target: id }, signal())).sourceResults[0].error.code, 'UPSTREAM_BROKEN')
})

test('comments preserve stable ids and explicit parent relationship, without claiming complete tree', async (t) => {
  const { service, calls } = await fixture(t, async () => [{ rpid: '123456', author: '用户', text: '噪声偏大', time: '2026-12-01 01:00', likes: 3, cookie: 'PRIVATE_COOKIE' }])
  const result = await service.execute({ action: 'comments', sources: ['bilibili'], kind: 'video', target: id, parentCommentId: '12345' }, signal())
  const item = result.sourceResults[0].items[0]
  assert.equal(item.commentId, '123456')
  assert.equal(item.replyTo, '12345')
  assert.equal(item.isReply, true)
  assert.equal(item.parentId, id)
  assert.equal(item.publishedAt, '2026-12-01T01:00:00Z')
  assert.ok(calls.find(c => c.args.includes('--parent')))
  assert.match(result.sourceResults[0].warnings.join(), /不能视为全部评论/)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COOKIE/)
})

test('subtitle exposes timeline, language, part and continuation; wrong language is not silently accepted', async (t) => {
  const { service } = await fixture(t, async () => subtitles)
  const query = { action: 'subtitle', sources: ['bilibili'], kind: 'video', target: id, page: 2, language: 'ai-zh' }
  const result = (await service.execute(query, signal())).sourceResults[0]
  assert.equal(result.items.length, 50)
  assert.equal(result.items[0].fromSeconds, 0)
  assert.equal(result.items[0].subtitleType, 'ai')
  assert.equal(result.items[0].part, 2)
  assert.equal(result.totalSegments, 55)
  assert.equal(result.nextSubtitleOffset, 50)
  assert.match(result.warnings.join(), /不能视为完整/)
  const rest = (await service.execute({ ...query, subtitleOffset: result.nextSubtitleOffset }, signal())).sourceResults[0]
  assert.equal(rest.items.length, 5)
  assert.equal(rest.items[0].fromSeconds, 50)
  assert.equal(rest.nextSubtitleOffset, undefined)
  assert.equal((await service.execute({ ...query, language: 'en-US' }, signal())).sourceResults[0].error.code, 'NOT_FOUND')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COOKIE/)
})

test('network off, unsupported kind/action and invalid filters do not send platform requests', async (t) => {
  const { service, calls } = await fixture(t)
  assert.equal((await service.execute(input, signal(), false)).sourceResults[0].error.code, 'NETWORK_DISABLED')
  assert.equal(calls.length, 0)
  for (const change of [{ sort: 'latest' }, { withReplies: true }, { page: 2 }, { subtitleOffset: 1 }]) assert.equal((await service.execute({ ...input, ...change }, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  assert.equal((await service.execute({ ...input, kind: 'product' }, signal())).sourceResults[0].error.code, 'UNSUPPORTED')
  assert.equal(calls.filter(c => c.args[0] === 'browser' || c.args[0] === 'bilibili').length, 0)
  assert.equal((await service.execute({ action: 'subtitle', sources: ['xiaohongshu'], kind: 'note', target: url }, signal())).sourceResults[0].error.code, 'UNSUPPORTED')
})

test('binding, login and reference invalidation are scoped to Bilibili', async (t) => {
  const { service, calls } = await fixture(t)
  await service.command({ method: 'bind', source: 'xiaohongshu', profileId: 'browser-b' })
  const found = await service.execute(input, signal())
  const refId = found.sourceResults[0].items[0].refId
  await service.command({ method: 'openReference', refId })
  assert.equal(calls.at(-2).args.at(-1), url)
  await service.command({ method: 'login', source: 'bilibili' })
  assert.ok(calls.some(c => c.args.includes('https://www.bilibili.com/')))
  await service.command({ method: 'disconnect', source: 'bilibili' })
  await assert.rejects(service.command({ method: 'openReference', refId }), { code: 'NOT_FOUND' })
  const states = (await service.execute({ action: 'sources' }, signal())).channels
  assert.equal(states.find(c => c.source === 'xiaohongshu').profileId, 'browser-b')
  assert.equal(states.find(c => c.source === 'bilibili').profileId, undefined)
})

test('cancelled search releases only its session with a bounded cleanup call', async () => {
  const controller = new AbortController()
  const calls = []
  await assert.rejects(researchBilibili(input, {
    profileId: 'browser-b', signal: controller.signal, ref: () => 'ref',
    run: async (args, options) => {
      calls.push({ args, options })
      if (args.includes('close')) return {}
      controller.abort()
      throw new Error('aborted')
    },
  }), { code: 'CANCELLED' })
  assert.equal(calls.at(-1).args.at(-1), 'close')
  assert.equal(calls.at(-1).options.signal, undefined)
  assert.equal(calls.at(-1).options.timeout, 5000)
  assert.equal(calls[0].args[2], calls.at(-1).args[2])
})

test('Bilibili upstream errors distinguish blocked, empty, expired and ambiguous permissions', () => {
  assert.equal(cliError({ error: { code: 'AUTH_REQUIRED', message: '[风控拦截/未登录]' } }, 'bilibili').code, 'PLATFORM_BLOCKED')
  assert.equal(cliError({ error: { code: 'EMPTY_RESULT', message: 'bilibili subtitle returned no data' } }, 'bilibili').code, 'NOT_FOUND')
  assert.equal(cliError({ error: { code: 'AUTH_REQUIRED', message: 'permission (-403)' } }, 'bilibili').code, 'UPSTREAM_BROKEN')
  assert.equal(cliError({ error: { code: 'COMMAND_EXEC', message: '-101' } }, 'bilibili').code, 'NEED_LOGIN')
})

test('anonymous nav -101 with WBI keys does not incorrectly gate public search behind login', async (t) => {
  const { service } = await fixture(t, undefined, { ...nav, code: -101 })
  assert.equal((await service.execute(input, signal())).status, 'success')
})
