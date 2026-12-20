import { fakeXhs, xhsFeeds } from './xhs-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { ResearchError, cliError } from '../desktop-dist/research-runtime.mjs'
import { jdProductUrl, collectJdPage } from '../desktop-dist/research-jd.mjs'
import { createResearchTool } from '../desktop-dist/research-tools.mjs'

const url = 'https://item.jd.com/100123.html'
const noteUrl = 'https://www.xiaohongshu.com/explore/note-1?xsec_token=PRIVATE_ACCESS_TOKEN'
const jdSearch = { action: 'search', sources: ['jd'], kind: 'product', query: '商用制冰机', limit: 5 }
const noteSearch = { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '咖啡' }
const signal = () => new AbortController().signal
const product = (extra = {}) => ({ id: '100123', title: '商用制冰机', shop: '测试设备店', priceText: '¥899 起', priceConditions: '领取优惠券，运费另计', specs: { '产冰量': '40kg/天', '电压': '220V' }, ...extra })
const snapshot = (extra = {}) => ({ gate: 'ok', loaded: true, emptyConfirmed: false, products: [product()], comments: [], ...extra })
async function fixture(t, response = snapshot()) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-jd-test-'))
  t.after(async () => { assert.equal(dirname(profile), resolve(tmpdir())); await rm(profile, { recursive: true, force: true }) })
  const calls = []
  const run = async (args, options = {}) => {
    calls.push({ args, options })
    if (args[0] === 'profile') return { daemonRunning: true, profiles: [{ contextId: 'test-browser', connected: true }, { contextId: 'second-browser', connected: true }] }
    if (args[0] === 'xiaohongshu') return [{ title: '探店笔记', url: noteUrl }]
    if (args.includes('eval')) return typeof response === 'function' ? response(args, options) : response
    return {}
  }
  const xhs = fakeXhs(async () => xhsFeeds())
  const service = createResearchService(profile, { run, xhs, searchInterval: 0 })
  await service.status()
  await service.command({ method: 'bind', profileId: 'test-browser', source: 'jd' })
  calls.length = 0
  return { service, profile, calls, run, xhs }
}

test('legacy XHS OpenCLI binding is retired while cooldown survives unrelated JD changes', async (t) => {
  const { profile, run } = await fixture(t)
  const retryAfter = new Date(Date.now() + 3_600_000).toISOString()
  const path = join(profile, 'research', 'connection.json')
  await writeFile(path, JSON.stringify({ version: 1, profileId: 'test-browser', retryAfter }))
  const migrated = createResearchService(profile, { run, searchInterval: 0 })
  let state = await migrated.status()
  assert.equal(state.channels.find((entry) => entry.source === 'xiaohongshu').state, 'not_configured')
  assert.equal(state.channels.find((entry) => entry.source === 'jd').profileId, undefined)
  await migrated.command({ method: 'bind', profileId: 'second-browser', source: 'jd' })
  await migrated.command({ method: 'disconnect', source: 'jd' })
  state = await migrated.status()
  assert.equal(state.channels.find((entry) => entry.source === 'xiaohongshu').profileId, undefined)
  assert.equal(state.channels.find((entry) => entry.source === 'xiaohongshu').retryAfter, retryAfter)
  const saved = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.channels.xiaohongshu.profileId, undefined)
  assert.equal(saved.channels.xiaohongshu.retryAfter, retryAfter)
  assert.equal(saved.channels.jd.profileId, undefined)
})

test('JD can be unconfigured without blocking Xiaohongshu or probing the browser for JD', async (t) => {
  const { service, calls } = await fixture(t)
  await service.command({ method: 'disconnect', source: 'jd' })
  calls.length = 0
  const failed = await service.execute(jdSearch, signal())
  assert.equal(failed.sourceResults[0].error.code, 'NEED_SETUP')
  assert.equal(calls.length, 0)
  const success = await service.execute(noteSearch, signal())
  assert.equal(success.status, 'success')
})

test('JD search keeps query data in the encoded URL, uses one owned session, and strips unknown fields', async (t) => {
  const { service, calls } = await fixture(t, snapshot({ products: [product({ cookie: 'PRIVATE_COOKIE', account: 'PRIVATE_ACCOUNT' })] }))
  const query = '冰机"; globalThis.BAD = true; // &coupon=private'
  const result = await service.execute({ ...jdSearch, query }, signal())
  assert.equal(result.status, 'success')
  const item = result.sourceResults[0].items[0]
  assert.equal(item.productId, '100123')
  assert.equal(item.url, url)
  assert.equal(item.price.text, '¥899 起')
  assert.equal(item.price.basis, 'page_display')
  assert.equal(item.specs['产冰量'], '40kg/天')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COOKIE|PRIVATE_ACCOUNT/)
  const browser = calls.filter((entry) => entry.args[0] === 'browser')
  assert.equal(browser.length, 3)
  assert.equal(new URL(browser[0].args.at(-1)).searchParams.get('keyword'), query)
  assert.equal(new Set(browser.map((entry) => entry.args[2])).size, 1)
  assert.ok(browser.every((entry) => entry.options.profileId === 'test-browser' && entry.options.source === 'jd'))
  assert.equal(browser.at(-1).args.at(-1), 'close')
  assert.ok(browser.slice(0, 2).every((entry) => entry.options.signal instanceof AbortSignal))
  await service.execute(jdSearch, signal())
  assert.notEqual(calls.filter((entry) => entry.args.includes('open'))[1].args[2], browser[0].args[2])
})

test('search reference drives JD detail and source opening in the selected browser', async (t) => {
  const { service, calls } = await fixture(t)
  const found = await service.execute(jdSearch, signal())
  const refId = found.sourceResults[0].items[0].refId
  const detail = await service.execute({ action: 'read', sources: ['jd'], kind: 'product', target: refId }, signal())
  assert.equal(detail.status, 'success')
  assert.equal(detail.sourceResults[0].scope, 'product_details')
  assert.equal(detail.sourceResults[0].items[0].productId, '100123')
  assert.equal(calls.filter((entry) => entry.args.includes('open'))[1].args.at(-1), url)
  await service.command({ method: 'openReference', refId })
  const open = calls.at(-2)
  assert.equal(open.options.profileId, 'test-browser')
  assert.equal(open.args.at(-1), url)
  assert.ok(open.args.includes('foreground'))
})

test('cross-channel references are rejected, and disconnecting JD keeps Xiaohongshu references valid', async (t) => {
  const { service, calls } = await fixture(t)
  const jd = (await service.execute(jdSearch, signal())).sourceResults[0].items[0].refId
  const note = (await service.execute(noteSearch, signal())).sourceResults[0].items[0].refId
  calls.length = 0
  for (const input of [
    { action: 'read', sources: ['jd'], kind: 'product', target: note },
    { action: 'comments', sources: ['xiaohongshu'], kind: 'note', target: jd },
  ]) {
    assert.equal((await service.execute(input, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  }
  assert.equal(calls.filter((entry) => entry.args[0] !== 'profile').length, 0)
  await service.command({ method: 'disconnect', source: 'jd' })
  await assert.rejects(service.command({ method: 'openReference', refId: jd }), (error) => error.code === 'NOT_FOUND')
  await service.command({ method: 'openReference', refId: note })
  assert.equal((await service.command({ method: 'openReference', refId: note })).referenceUrl, 'https://www.xiaohongshu.com/explore/note-1')
})

test('JD comments preserve sample scope, missing dates, truncation, reported totals, and the actual upper limit', async (t) => {
  const comments = Array.from({ length: 20 }, (_, index) => ({ text: '评价文字 ' + index, author: '用户' + index, truncated: index === 0 }))
  const { service } = await fixture(t, snapshot({ products: [], comments, reportedTotal: '10万+' }))
  const result = await service.execute({ action: 'comments', sources: ['jd'], kind: 'product', target: url, limit: 50 }, signal())
  const source = result.sourceResults[0]
  assert.equal(source.status, 'success')
  assert.equal(source.scope, 'loaded_comments')
  assert.equal(source.completeness, 'partial')
  assert.equal(source.requestedLimit, 50)
  assert.equal(source.returnedCount, 20)
  assert.equal(source.loadedCount, 20)
  assert.equal(source.reportedTotal, '10万+')
  assert.equal(source.items[0].publishedAt, undefined)
  assert.equal(source.items[0].parentId, '100123')
  assert.equal(source.items[0].truncated, true)
  assert.match(source.warnings.join(), /最多返回 20 条/)
})

test('missing shop and price stay missing without inventing a self-operated store', async (t) => {
  const { service } = await fixture(t, snapshot({ products: [product({ shop: undefined, priceText: undefined })] }))
  const result = await service.execute({ ...jdSearch, action: 'read', target: url }, signal())
  const source = result.sourceResults[0]
  assert.equal(source.items[0].shop, undefined)
  assert.equal(source.items[0].price, undefined)
  assert.match(source.warnings.join(), /未读到展示价格/)
  assert.match(source.warnings.join(), /未据此推断京东自营/)
})

test('a rendered empty state is different from an unreadable page or mismatched product', async (t) => {
  let response = snapshot({ products: [], loaded: false })
  const { service } = await fixture(t, () => response)
  for (const action of ['search', 'read', 'comments']) {
    const failed = await service.execute({ ...jdSearch, action, target: url }, signal())
    assert.equal(failed.sourceResults[0].error.code, 'UPSTREAM_BROKEN')
  }
  response = snapshot({ products: [], loaded: true, emptyConfirmed: false })
  assert.equal((await service.execute(jdSearch, signal())).sourceResults[0].error.code, 'UPSTREAM_BROKEN')
  response = snapshot({ products: [], emptyConfirmed: true })
  const empty = await service.execute(jdSearch, signal())
  assert.equal(empty.status, 'success')
  assert.equal(empty.sourceResults[0].returnedCount, 0)
  response = snapshot({ products: [product({ id: '999' })] })
  assert.equal((await service.execute({ ...jdSearch, action: 'read', target: url }, signal())).sourceResults[0].error.code, 'UPSTREAM_BROKEN')
})

test('failed review HTTP responses cannot become zero-review success or a forced login request', async (t) => {
  for (const status of [401, 403, 404, 500]) {
    let response = snapshot({ products: [], comments: [], emptyConfirmed: true, reviewHttpStatus: status })
    const { service } = await fixture(t, () => response)
    const failed = await service.execute({ action: 'comments', sources: ['jd'], kind: 'product', target: url }, signal())
    assert.equal(failed.status, 'failed')
    assert.equal(failed.sourceResults[0].error.code, 'UPSTREAM_BROKEN')
    assert.match(failed.sourceResults[0].error.message, new RegExp('HTTP ' + status))
    assert.equal(failed.sourceResults[0].items.length, 0)
    response = snapshot()
    assert.equal((await service.execute({ action: 'read', sources: ['jd'], kind: 'product', target: url }, signal())).status, 'success')
  }
})

test('an HTTP 429 review response starts the same persisted JD cooldown as a frequency-control page', async (t) => {
  const { service, profile, calls } = await fixture(t, snapshot({ products: [], comments: [], reviewHttpStatus: 429 }))
  const result = await service.execute({ action: 'comments', sources: ['jd'], kind: 'product', target: url }, signal())
  assert.equal(result.sourceResults[0].error.code, 'RATE_LIMITED')
  calls.length = 0
  assert.equal((await service.execute(jdSearch, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  assert.equal(calls.length, 0)
  const saved = JSON.parse(await readFile(join(profile, 'research', 'connection.json'), 'utf8'))
  assert.ok(saved.channels.jd.retryAfter)
})

test('execution start callback waits until the JD queue grants execution', async (t) => {
  let evalCount = 0
  const { service, calls } = await fixture(t, async (args) => {
    if (args.includes('eval')) {
      evalCount += 1
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return snapshot()
  })
  const starts = []
  const first = service.execute(jdSearch, signal(), true, undefined, undefined, () => starts.push('first'))
  while (!calls.some((entry) => entry.args.includes('eval'))) await new Promise((resolve) => setTimeout(resolve, 1))
  const second = service.execute(jdSearch, signal(), true, undefined, undefined, () => starts.push('second'))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(starts, ['first'])
  assert.equal(evalCount, 1)
  await Promise.all([first, second])
  assert.deepEqual(starts, ['first', 'second'])
})

test('detail and review requests share a cancellable JD interval, not just search requests', async (t) => {
  const { profile, run, calls } = await fixture(t, snapshot({ comments: [{ text: '已加载的评价', truncated: false }] }))
  const service = createResearchService(profile, { run, searchInterval: 200 })
  assert.equal((await service.execute({ action: 'read', sources: ['jd'], kind: 'product', target: url }, signal())).status, 'success')
  calls.length = 0
  const controller = new AbortController()
  const next = service.execute({ action: 'comments', sources: ['jd'], kind: 'product', target: url }, controller.signal)
  const timer = setTimeout(() => controller.abort(), 10)
  try {
    await assert.rejects(next, (error) => error.code === 'CANCELLED')
    assert.equal(calls.filter((entry) => entry.args[0] === 'browser').length, 0)
  } finally { clearTimeout(timer) }
})

test('product source links are checked against both the JD origin and the returned SKU', async (t) => {
  let response = snapshot({ products: [product({ url: url + '?tracking=removed' })] })
  const { service } = await fixture(t, () => response)
  assert.equal((await service.execute(jdSearch, signal())).sourceResults[0].items[0].url, url)
  for (const badUrl of ['https://evil.test/100123.html', 'https://item.jd.com/999.html']) {
    response = snapshot({ products: [product({ url: badUrl })] })
    const failed = await service.execute(jdSearch, signal())
    assert.equal(failed.sourceResults[0].error.code, 'UPSTREAM_BROKEN')
  }
})

test('JD gate failures stop repeat attempts, close the owned session, and leave Xiaohongshu usable', async (t) => {
  for (const [gate, expected] of [['login', 'NEED_LOGIN'], ['verification', 'PLATFORM_BLOCKED']]) {
    let response = snapshot({ gate, loaded: false, products: [] })
    const { service, calls } = await fixture(t, () => response)
    const first = await service.execute(jdSearch, signal())
    assert.equal(first.sourceResults[0].error.code, expected)
    assert.equal(calls.filter((entry) => entry.args.includes('close')).length, 1)
    await service.execute(jdSearch, signal())
    assert.equal(calls.filter((entry) => entry.args.includes('eval')).length, 1)
    assert.equal((await service.execute(noteSearch, signal())).status, 'success')
    await service.command({ method: 'login', source: 'jd' })
    assert.equal(calls.find((entry) => entry.args.includes('foreground')).args.at(-1), 'https://www.jd.com')
    response = snapshot()
    assert.equal((await service.execute(jdSearch, signal())).status, 'success')
  }
})

test('JD cooldown persists independently through reconnect and restart', async (t) => {
  let attempts = 0
  const { service, profile, run, xhs } = await fixture(t, () => { attempts++; return snapshot({ gate: 'rate_limited', loaded: false, products: [] }) })
  assert.equal((await service.execute(jdSearch, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  await service.command({ method: 'disconnect', source: 'jd' })
  await service.command({ method: 'bind', profileId: 'test-browser', source: 'jd' })
  const restarted = createResearchService(profile, { run, xhs, searchInterval: 0 })
  assert.equal((await restarted.execute(jdSearch, signal())).sourceResults[0].error.code, 'RATE_LIMITED')
  assert.equal((await restarted.execute(noteSearch, signal())).status, 'success')
  assert.equal(attempts, 1)
  const saved = JSON.parse(await readFile(join(profile, 'research', 'connection.json'), 'utf8'))
  assert.ok(saved.channels.jd.retryAfter)
  assert.equal(saved.channels.xiaohongshu.retryAfter, undefined)
})

test('retrying during a cooldown does not keep extending its expiry', async (t) => {
  const { profile, run } = await fixture(t, snapshot({ gate: 'rate_limited', loaded: false, products: [] }))
  let clock = Date.now()
  const service = createResearchService(profile, { run, searchInterval: 0, now: () => clock })
  const first = await service.execute(jdSearch, signal())
  const expiry = first.sourceResults[0].error.retryAfter
  clock += 30 * 60_000
  const retry = await service.execute(jdSearch, signal())
  assert.equal(retry.sourceResults[0].error.retryAfter, expiry)
  const saved = JSON.parse(await readFile(join(profile, 'research', 'connection.json'), 'utf8'))
  assert.equal(saved.channels.jd.retryAfter, expiry)
})

test('JD rejects unsupported filters, wrong kinds, bad targets, and offline network calls before browser access', async (t) => {
  const { service, calls } = await fixture(t)
  for (const extra of [{ sort: 'latest' }, { publishTime: 'week' }, { withReplies: false }]) {
    assert.equal((await service.execute({ ...jdSearch, ...extra }, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  }
  assert.equal((await service.execute({ ...jdSearch, kind: 'note' }, signal())).sourceResults[0].error.code, 'UNSUPPORTED')
  assert.equal((await service.execute({ ...jdSearch, action: 'read', target: 'https://item.jd.com.evil.test/100123.html' }, signal())).sourceResults[0].error.code, 'BAD_INPUT')
  assert.equal((await service.execute(jdSearch, signal(), false)).sourceResults[0].error.code, 'NETWORK_DISABLED')
  assert.equal(calls.length, 0)
})

test('a mixed-channel request retains valid JD evidence and SDK partial success', async (t) => {
  const { service } = await fixture(t)
  const events = []
  const tool = createResearchTool(service, signal(), (event) => events.push(event), true)
  const result = await tool.handler({ ...jdSearch, sources: ['taobao', 'jd', 'suning'] }, {})
  assert.notEqual(result.isError, true)
  const data = JSON.parse(result.content[0].text)
  assert.equal(data.status, 'partial')
  assert.equal(data.sourceResults[1].items[0].productId, '100123')
  assert.equal(data.sourceResults[0].error.code, 'UNSUPPORTED')
  assert.deepEqual(events.map((event) => event.type), ['tool_start', 'channel_recovery', 'tool_result'])
  assert.equal(events.find((event) => event.type === 'channel_recovery').card.source, 'suning')
})

test('JD cancellation releases only its own session, suppresses late data, and unblocks the queue', async (t) => {
  let started
  const waiting = new Promise((resolve) => { started = resolve })
  let first = true
  const { service, calls } = await fixture(t, async (_args, options) => {
    if (first) {
      first = false
      started()
      await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    return snapshot()
  })
  const controller = new AbortController()
  const active = service.execute(jdSearch, controller.signal)
  await waiting
  const next = service.execute(jdSearch, signal())
  controller.abort()
  await assert.rejects(active, (error) => error.code === 'CANCELLED')
  assert.equal((await next).status, 'success')
  const closed = calls.filter((entry) => entry.args.includes('close'))
  assert.equal(closed.length, 2)
  assert.notEqual(closed[0].args[2], closed[1].args[2])
  assert.ok(closed.every((entry) => !entry.options.signal?.aborted && entry.options.timeout === 5000))
})

test('direct JD URLs are strictly validated and canonicalized', () => {
  assert.equal(jdProductUrl(url + '?utm_source=test&cookie=PRIVATE'), url)
  for (const target of ['http://item.jd.com/1.html', 'https://item.jd.com:444/1.html', 'https://user:pass@item.jd.com/1.html',
    'https://evil.item.jd.com/1.html', 'https://item.jd.com/1.html/extra', 'https://item.jd.com/abc.html', 'https://127.0.0.1/1.html']) {
    assert.throws(() => jdProductUrl(target), (error) => error.code === 'BAD_INPUT')
  }
  const error = cliError({ error: { code: 'AUTH_REQUIRED', message: 'PRIVATE_COOKIE requires login' } }, 'jd')
  assert.match(error.message, /京东/)
  assert.doesNotMatch(error.message, /小红书|PRIVATE_COOKIE/)
  assert.equal(cliError({ error: { code: 'COMMAND_EXEC', message: 'PC频控页 -京东商城' } }, 'jd').code, 'RATE_LIMITED')
  assert.ok(collectJdPage.toString().length < 24_000, 'serialized page script must fit the Windows process command-line limit')
})

test('rejected HTTP product credentials never enter the visible tool trace', async (t) => {
  const { service } = await fixture(t)
  const events = []
  const tool = createResearchTool(service, signal(), (event) => events.push(event), true)
  const result = await tool.handler({ action: 'read', sources: ['jd'], kind: 'product',
    target: 'http://PRIVATE_USER:PRIVATE_PASSWORD@item.jd.com/100123.html?cookie=PRIVATE_COOKIE' }, {})
  assert.equal(result.isError, true)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_USER|PRIVATE_PASSWORD|PRIVATE_COOKIE/)
})
