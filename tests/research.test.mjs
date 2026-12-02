import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createResearchService, noteUrl } from '../desktop-dist/research-service.mjs'
import { createOpenCliRuntime, updateOpenCliService, cliError, parseCliOutput, ResearchError } from '../desktop-dist/research-runtime.mjs'
import { createResearchTool } from '../desktop-dist/research-tools.mjs'

const signed = 'https://www.xiaohongshu.com/search_result/test-note?xsec_token=private-note-token&xsec_source=pc_search'
const searchInput = { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '杭州 咖啡', limit: 5 }
const signal = () => new AbortController().signal
async function fixture(t, responder = async () => []) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-research-test-'))
  t.after(async () => { assert.equal(dirname(profile), resolve(tmpdir())); await rm(profile, { recursive: true, force: true }) })
  const calls = []
  const run = async (args, options) => {
    calls.push({ args, options })
    if (args[0] === 'profile') return { daemonRunning: true, profiles: [{ contextId: 'owned-browser', alias: '测试浏览器', connected: true }] }
    return responder(args, options)
  }
  const service = createResearchService(profile, { run, prepare: async () => {}, searchInterval: 0 })
  await service.command({ method: 'bind', profileId: 'owned-browser' })
  calls.length = 0
  return { service, calls, profile, run }
}
const noteRows = () => [{ title: '测试笔记', author: '测试作者', likes: '12', published_at: '2026-11-01', url: signed, cookie: 'MUST_NOT_LEAK' }]

test('real bundled OpenCLI metadata commands use their intrinsic JSON wire format', async (t) => {
  const { profile } = await fixture(t)
  const runtime = createOpenCliRuntime(profile)
  const result = await runtime.run(['profile', 'list'], { timeout: 10_000 })
  assert.equal(typeof result.daemonRunning, 'boolean')
  assert.ok(Array.isArray(result.profiles))
})

test('sources returns local capability state without opening a browser or requiring all logins', async (t) => {
  const { profile } = await fixture(t)
  const calls = []
  const service = createResearchService(profile, { run: async (args) => { calls.push(args); throw Error('should not run') } })
  const result = await service.execute({ action: 'sources' }, signal(), false)
  assert.equal(result.channels.length, 7)
  assert.equal(result.channels.find((entry) => entry.source === 'xiaohongshu').implemented, true)
  assert.equal(result.channels.filter((entry) => entry.implemented).length, 5)
  assert.deepEqual(calls, [])
})

test('search pins the selected profile, preserves query as an argument, and excludes private fields and tokens', async (t) => {
  const { service, calls, profile, run } = await fixture(t, async () => noteRows())
  const query = '咖啡"; echo should-not-execute; #'
  const result = await service.execute({ ...searchInput, query }, signal())
  assert.equal(result.status, 'success')
  const call = calls.find((entry) => entry.args[0] === 'xiaohongshu')
  assert.equal(call.options.profileId, 'owned-browser')
  assert.equal(call.args[2], query)
  assert.equal(result.sourceResults[0].items[0].title, '测试笔记')
  assert.doesNotMatch(JSON.stringify(result), /private-note-token|MUST_NOT_LEAK/)
  const restarted = createResearchService(profile, { run, searchInterval: 0 })
  assert.equal((await restarted.status()).channels.find((entry) => entry.source === 'xiaohongshu').profileId, 'owned-browser')
})

test('read uses the signed search reference and extracts the upstream content field', async (t) => {
  const { service, calls } = await fixture(t, async (args) => args[1] === 'search' ? noteRows() : [
    { field: 'title', value: '测试标题' }, { field: 'author', value: '作者' }, { field: 'content', value: '实际文字正文' },
  ])
  const found = await service.execute(searchInput, signal())
  const refId = found.sourceResults[0].items[0].refId
  const result = await service.execute({ action: 'read', sources: ['xiaohongshu'], kind: 'note', target: refId }, signal())
  assert.equal(result.sourceResults[0].items[0].text, '实际文字正文')
  assert.equal(calls.find((entry) => entry.args[1] === 'note').args[2], signed)
  assert.equal(result.sourceResults[0].scope, 'note_text')
  assert.match(result.sourceResults[0].warnings.join(), /图片或视频/)
  assert.doesNotMatch(JSON.stringify(result), /private-note-token/)
})

test('comments preserve reply relationships and explicitly remain a loaded sample', async (t) => {
  const { service } = await fixture(t, async (args) => args[1] === 'search' ? noteRows() : [
    { author: '用户', text: '排队稍久', time: '昨天', is_reply: false, likes: 2 },
    { author: '店家', text: '已调整出餐流程', time: '今天', is_reply: true, reply_to: '用户' },
  ])
  const result = await service.execute({ action: 'comments', sources: ['xiaohongshu'], kind: 'note', target: signed, limit: 20 }, signal())
  const source = result.sourceResults[0]
  assert.equal(source.returnedCount, 2)
  assert.equal(source.items[1].replyTo, '用户')
  assert.equal(source.items[1].isReply, true)
  assert.equal(source.completeness, 'partial')
  assert.equal(source.scope, 'loaded_comments')
  assert.match(source.warnings.join(), /不能视为全部评论/)
})

test('unsupported channels do not discard a successful Xiaohongshu result', async (t) => {
  const { service } = await fixture(t, async () => noteRows())
  const result = await service.execute({ ...searchInput, sources: ['jd', 'xiaohongshu', 'suning'] }, signal())
  assert.equal(result.status, 'partial')
  assert.equal(result.sourceResults[1].items.length, 1)
  assert.equal(result.sourceResults[0].error.code, 'UNSUPPORTED')
  assert.equal(result.sourceResults[2].error.code, 'UNSUPPORTED')
})

test('web disabled rejects network actions before even probing the browser', async (t) => {
  const { service, calls } = await fixture(t, async () => { throw Error('must not access website') })
  const result = await service.execute(searchInput, signal(), false)
  assert.equal(result.status, 'failed')
  assert.equal(result.sourceResults[0].error.code, 'NETWORK_DISABLED')
  assert.equal(calls.length, 0)
})

test('unbound channel fails locally without a platform request', async (t) => {
  const { profile } = await fixture(t)
  const service = createResearchService(join(profile, 'unbound'), { run: async () => { throw Error('must not run') } })
  const result = await service.execute(searchInput, signal())
  assert.equal(result.sourceResults[0].error.code, 'NEED_SETUP')
})

test('only direct HTTPS signed note URLs are accepted for detail and comments', () => {
  for (const bad of ['http://www.xiaohongshu.com/explore/abc?xsec_token=x', 'https://evil.xiaohongshu.com/explore/abc?xsec_token=x',
    'https://www.xiaohongshu.com.evil.test/explore/abc?xsec_token=x', 'https://user:pass@www.xiaohongshu.com/explore/abc?xsec_token=x',
    'https://www.xiaohongshu.com:444/explore/abc?xsec_token=x', 'https://www.xiaohongshu.com/explore/abc',
    'https://127.0.0.1/explore/abc?xsec_token=x']) {
    assert.throws(() => noteUrl(bad), (error) => error.code === 'BAD_INPUT')
  }
  assert.equal(noteUrl(signed + '&cookie=secret'), signed)
})

test('expired references and malformed rows are errors, never fabricated empty success', async (t) => {
  const { service } = await fixture(t, async () => [{ title: '没有有效链接的结果' }])
  const invalid = await service.execute({ action: 'read', sources: ['xiaohongshu'], kind: 'note', target: 'expired-reference' }, signal())
  assert.equal(invalid.sourceResults[0].error.code, 'NOT_FOUND')
  const malformed = await service.execute(searchInput, signal())
  assert.equal(malformed.sourceResults[0].error.code, 'UPSTREAM_BROKEN')
})

test('login and verification failures stop repeat platform attempts until the user reopens login', async (t) => {
  let platformCalls = 0
  const { service } = await fixture(t, async (args) => {
    if (args[0] === 'browser') return { page: 'login-page' }
    platformCalls++
    throw new ResearchError('NEED_LOGIN', '需要登录')
  })
  await service.execute(searchInput, signal())
  await service.execute(searchInput, signal())
  assert.equal(platformCalls, 1)
  await service.command({ method: 'login' })
  await service.execute(searchInput, signal())
  assert.equal(platformCalls, 2)
})

test('rate limit cooldown survives disconnect, reconnect, and app restart', async (t) => {
  let platformCalls = 0
  const { profile, run } = await fixture(t, async () => { platformCalls++; throw new ResearchError('RATE_LIMITED', '请稍后') })
  let clock = Date.now()
  const service = createResearchService(profile, { run, searchInterval: 0, now: () => clock })
  await service.execute(searchInput, signal())
  await service.command({ method: 'disconnect' })
  await service.command({ method: 'bind', profileId: 'owned-browser' })
  await service.execute(searchInput, signal())
  assert.equal(platformCalls, 1)
  const restarted = createResearchService(profile, { run, searchInterval: 0, now: () => clock })
  await restarted.execute(searchInput, signal())
  assert.equal(platformCalls, 1)
  clock += 3_600_001
  await restarted.execute(searchInput, signal())
  assert.equal(platformCalls, 2)
})

test('a cancelled queued request cannot let a third request overlap the first browser task', async (t) => {
  let releaseFirst
  let firstStarted
  const started = new Promise((resolve) => { firstStarted = resolve })
  const gate = new Promise((resolve) => { releaseFirst = resolve })
  const queries = []
  const { service } = await fixture(t, async (args) => {
    queries.push(args[2])
    if (args[2] === 'first') { firstStarted(); await gate }
    return noteRows()
  })
  const first = service.execute({ ...searchInput, query: 'first' }, signal())
  await started
  const controller = new AbortController()
  const second = service.execute({ ...searchInput, query: 'cancelled' }, controller.signal).then(() => assert.fail('must cancel'), (error) => assert.equal(error.code, 'CANCELLED'))
  const third = service.execute({ ...searchInput, query: 'third' }, signal())
  controller.abort()
  await second
  assert.deepEqual(queries, ['first'])
  await assert.rejects(service.command({ method: 'disconnect' }), (error) => error.code === 'BUSY')
  releaseFirst()
  await Promise.all([first, third])
  assert.deepEqual(queries, ['first', 'third'])
})

test('upstream failures are classified without echoing raw credentials', () => {
  const cases = [['AUTH_REQUIRED', 'login', 'NEED_LOGIN'], ['SECURITY_BLOCK', '验证码', 'PLATFORM_BLOCKED'], ['RATE_LIMITED', 'HTTP 429', 'RATE_LIMITED'],
    ['BROWSER_CONNECT', 'extension not connected', 'NEED_SETUP'], ['TIMEOUT', 'timed out', 'TIMEOUT'], ['COMMAND_EXEC', 'HTTP 403 network', 'UPSTREAM_BROKEN']]
  for (const [code, message, expected] of cases) {
    const error = cliError({ error: { code, message: message + ' Cookie: SECRET_COOKIE_VALUE' } })
    assert.equal(error.code, expected)
    assert.doesNotMatch(error.message, /SECRET_COOKIE_VALUE/)
  }
  assert.deepEqual(parseCliOutput('Node warning\n{"ok":true,"data":[]}'), { ok: true, data: [] })
  assert.throws(() => parseCliOutput('SECRET_COOKIE_VALUE'), (error) => error.code === 'UPSTREAM_BROKEN' && !error.message.includes('SECRET'))
})

test('the SDK research tool emits one start/result pair and keeps partial results usable', async (t) => {
  const { service } = await fixture(t, async () => noteRows())
  const events = []
  const tool = createResearchTool(service, signal(), (event) => events.push(event), true)
  const result = await tool.handler({ ...searchInput, sources: ['xiaohongshu', 'jd'] }, {})
  assert.notEqual(result.isError, true)
  assert.equal(JSON.parse(result.content[0].text).status, 'partial')
  assert.deepEqual(events.map((event) => event.type), ['tool_start', 'tool_result'])
  assert.equal(events[0].call_id, events[1].call_id)
  assert.equal(events[1].ok, true)
  assert.doesNotMatch(JSON.stringify(events), /private-note-token|MUST_NOT_LEAK/)
})

test('source opening uses a private signed reference in the explicitly bound browser, and expires on disconnect', async (t) => {
  const { service, calls } = await fixture(t, async (args) => args[1] === 'search' ? noteRows() : { page: 'evidence-page' })
  const found = await service.execute(searchInput, signal())
  const refId = found.sourceResults[0].items[0].refId
  await service.command({ method: 'openReference', refId })
  const open = calls.find((entry) => entry.args[0] === 'browser')
  assert.equal(open.args.at(-1), signed)
  assert.equal(open.options.profileId, 'owned-browser')
  assert.ok(open.args.includes('foreground'))
  await service.command({ method: 'disconnect' })
  await assert.rejects(service.command({ method: 'openReference', refId }), (error) => error.code === 'NOT_FOUND')
})

test('invalid credential-bearing URLs are redacted from visible tool events before rejection', async (t) => {
  const { service } = await fixture(t)
  const events = []
  const tool = createResearchTool(service, signal(), (event) => events.push(event), true)
  const result = await tool.handler({ action: 'read', sources: ['xiaohongshu'], kind: 'note',
    target: 'https://username:PRIVATE_PASSWORD@www.xiaohongshu.com/explore/abc?xsec_token=PRIVATE_TOKEN' }, {})
  assert.equal(result.isError, true)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_PASSWORD|PRIVATE_TOKEN|username/)
})

test('an older shared daemon is reported without restarting it or disabling the capability registry', async (t) => {
  const { profile } = await fixture(t)
  const calls = []
  const service = createResearchService(profile, { prepare: async () => { throw Error('refresh must not restart an old daemon') }, run: async (args) => {
    calls.push(args)
    assert.equal(args[0], 'profile')
    return { daemonRunning: true, daemonStale: true, profiles: [{ contextId: 'owned-browser', connected: true }] }
  } })
  const status = await service.status()
  assert.equal(status.daemonStale, true)
  assert.equal(status.channels.length, 7)
  assert.equal(status.channels.find((entry) => entry.source === 'xiaohongshu').state, 'not_configured')
  assert.match(status.channels[2].message, /更新连接服务/)
  assert.equal(status.profiles[0].connected, false)
  const result = await service.execute(searchInput, signal())
  assert.equal(result.sourceResults[0].error.code, 'NEED_SETUP')
  assert.equal((await service.command({ method: 'prepare' })).daemonStale, true)
  assert.ok(calls.every((args) => args[0] === 'profile'))
})

test('explicit service update replaces an idle old daemon and waits for it to exit before preparing', async () => {
  const calls = []
  let running = true
  await updateOpenCliService(async (args) => {
    calls.push(args)
    if (args[1] === 'stop') { running = false; return { running: false, stopped: true } }
    return { running, stale: running, pending: 0 }
  }, async () => { assert.equal(running, false); calls.push(['prepare']) })
  assert.deepEqual(calls, [['daemon', 'status'], ['daemon', 'stop'], ['daemon', 'status'], ['prepare']])
})

test('the settings update action clears the obsolete warning without implicitly binding a browser', async (t) => {
  const { profile, service: configured } = await fixture(t)
  await configured.command({ method: 'disconnect' })
  let running = true
  let stale = true
  const service = createResearchService(profile, {
    run: async (args) => {
      if (args[0] === 'profile') return { daemonRunning: running, daemonStale: stale, profiles: [{ contextId: 'owned-browser', connected: true }] }
      if (args[1] === 'stop') { running = false; return { running: false } }
      return { running, stale, pending: 0 }
    },
    prepare: async () => { running = true; stale = false },
  })
  assert.equal((await service.status()).daemonStale, true)
  const updated = await service.command({ method: 'updateService' })
  assert.equal(updated.daemonStale, false)
  assert.equal(updated.channels.length, 7)
  assert.equal(updated.channels[2].state, 'not_configured')
  assert.equal(updated.channels[2].profileId, undefined)
  assert.doesNotMatch(updated.channels[2].message, /更新/)
})

test('service update refuses an active or unsettled query without stopping the shared daemon', async () => {
  for (const work of [{ pending: 1 }, { commandResultUnknown: 1 }]) {
    const calls = []
    await assert.rejects(updateOpenCliService(async (args) => {
      calls.push(args)
      return { running: true, stale: true, ...work }
    }, async () => { throw Error('must not prepare') }), (error) => error.code === 'BUSY')
    assert.deepEqual(calls, [['daemon', 'status']])
  }
})

test('service update keeps a compatible shared daemon and never force-kills a failed shutdown', async () => {
  const calls = []
  await updateOpenCliService(async (args) => { calls.push(args); return { running: true, stale: false } }, async () => { calls.push(['prepare']) })
  assert.deepEqual(calls, [['daemon', 'status'], ['prepare']])
  const failed = []
  await assert.rejects(updateOpenCliService(async (args) => {
    failed.push(args)
    return { running: true, stale: true }
  }, async () => { throw Error('must not prepare') }), (error) => error.code === 'NEED_SETUP')
  assert.deepEqual(failed, [['daemon', 'status'], ['daemon', 'stop']])
})

test('cancelling an in-flight request publishes no late result and releases the query queue', async (t) => {
  let firstStarted
  const started = new Promise((resolve) => { firstStarted = resolve })
  const { service } = await fixture(t, async (args, options) => {
    if (args[2] === 'slow') {
      firstStarted()
      await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('cancelled upstream')), { once: true }))
    }
    return noteRows()
  })
  const controller = new AbortController()
  const active = service.execute({ ...searchInput, query: 'slow' }, controller.signal)
  await started
  controller.abort()
  await assert.rejects(active, (error) => error.code === 'CANCELLED')
  const next = await service.execute(searchInput, signal())
  assert.equal(next.status, 'success')
  assert.equal(next.sourceResults[0].items.length, 1)
})

test('login can open recovery Chrome without touching an old shared daemon; evidence still requires a live bridge', async (t) => {
  const { profile } = await fixture(t)
  let stale = false
  let browserCalls = 0
  let recoveryOpened = 0
  const service = createResearchService(profile, { searchInterval: 0, openBrowser: async () => { recoveryOpened++ }, run: async (args) => {
    if (args[0] === 'profile') return { daemonRunning: true, daemonStale: stale, profiles: [{ contextId: 'owned-browser', connected: true }] }
    if (args[0] === 'browser') { browserCalls++; return {} }
    return noteRows()
  } })
  const found = await service.execute(searchInput, signal())
  const refId = found.sourceResults[0].items[0].refId
  stale = true
  await service.command({ method: 'login' })
  assert.equal(recoveryOpened, 1)
  await assert.rejects(service.command({ method: 'openReference', refId }), (error) => error.code === 'NEED_SETUP')
  assert.equal(browserCalls, 0)
})
