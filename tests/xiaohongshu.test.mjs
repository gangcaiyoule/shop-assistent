import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createXhsRuntime, XHS_PROFILE, XHS_AGENT_TOOLS, xhsError } from '../desktop-dist/xiaohongshu-runtime.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { createResearchTool } from '../desktop-dist/research-tools.mjs'
import { safeXhsTrace } from '../desktop-dist/sdk-events.mjs'
import { fakeXhs, xhsFeeds } from './xhs-fixture.mjs'

const search = { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '咖啡机', limit: 5 }
const signal = () => new AbortController().signal
async function fixture(t, responder = async () => xhsFeeds(), extra = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-'))
  const xhs = fakeXhs(responder, extra)
  const calls = []
  const service = createResearchService(profile, { xhs, searchInterval: 0, run: async (args) => { calls.push(args); throw Error('OpenCLI unavailable') } })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  return { profile, service, xhs, calls }
}

test('XHS search uses MCP filters, preserves citations and works without OpenCLI', async t => {
  const requests = []
  const { service, calls } = await fixture(t, async (name, args) => { requests.push({ name, args }); return xhsFeeds() })
  const result = await service.execute({ ...search, sort: 'latest', publishTime: 'week' }, signal())
  assert.equal(result.status, 'success')
  assert.equal(requests[0].name, 'search_feeds')
  assert.equal(requests[0].args.filters.sort_by, '最新')
  assert.equal(requests[0].args.filters.publish_time, '一周内')
  const item = result.sourceResults[0].items[0]
  assert.equal(item.title, '探店笔记')
  assert.equal(item.likes, '12')
  assert.equal(item.url, 'https://www.xiaohongshu.com/explore/note-1')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_ACCESS_TOKEN/)
  assert.deepEqual(calls, [])
  const opened = await service.command({ method: 'openReference', refId: item.refId })
  assert.equal(opened.referenceUrl, item.url)
  assert.equal(opened.channels.find(c => c.source === 'xiaohongshu').backend, 'mcp')
})

test('detail and loaded comments resolve the private signed reference only inside the adapter', async t => {
  const requests = []
  const { service } = await fixture(t, async (name, args) => {
    requests.push({ name, args })
    return name === 'search_feeds' ? xhsFeeds() : { feed_id: 'note-1', data: { note: { title: '标题', desc: '实际正文', user: { nickname: '作者' } }, comments: { list: [{ id: 'comment-1', content: '多少钱', userInfo: { nickname: '买家' }, subComments: [{ id: 'reply-1', content: '请看标价', userInfo: { nickname: '店家' } }] }] } } }
  })
  const ref = (await service.execute(search, signal())).sourceResults[0].items[0].refId
  const result = await service.execute({ ...search, action: 'read', target: ref }, signal())
  assert.equal(result.sourceResults[0].items[0].text, '实际正文')
  const comments = await service.execute({ ...search, action: 'comments', target: ref }, signal())
  assert.equal(comments.sourceResults[0].returnedCount, 2)
  assert.equal(comments.sourceResults[0].items[1].replyTo, '买家')
  assert.equal(requests[1].args.xsec_token, 'PRIVATE_ACCESS_TOKEN')
  assert.equal(requests[2].args.load_all_comments, true)
  assert.doesNotMatch(JSON.stringify([result, comments]), /PRIVATE_ACCESS_TOKEN/)
  await service.command({ method: 'disconnect', source: 'xiaohongshu' })
  await assert.rejects(service.command({ method: 'openReference', refId: ref }), { code: 'NOT_FOUND' })
})

test('XHS channel validation fills note kind and explains invalid kinds', async t => {
  const { service } = await fixture(t, async (name, args) => name === 'search_feeds' ? xhsFeeds() : { feed_id: 'note-1', data: { note: { title: '标题', desc: '正文', user: { nickname: '作者' } } } })
  const ref = (await service.execute(search, signal())).sourceResults[0].items[0].refId
  const normalized = await service.execute({ action: 'read', sources: ['xiaohongshu'], target: ref }, signal())
  assert.equal(normalized.status, 'success')
  const invalid = await service.execute({ action: 'read', sources: ['xiaohongshu'], kind: 'product', target: ref }, signal())
  assert.equal(invalid.sourceResults[0].error.code, 'UNSUPPORTED')
  assert.match(invalid.sourceResults[0].error.userAction, /kind 设置为 note/)
})

test('malformed detail or search data is an error rather than an empty successful result', async t => {
  const { service } = await fixture(t, async () => ({ unexpected: [] }))
  assert.equal((await service.execute(search, signal())).sourceResults[0].error.code, 'UPSTREAM_BROKEN')
})

test('disabled networking and unconnected MCP make no platform requests, and show recovery', async t => {
  let attempts = 0
  const { service } = await fixture(t, async () => { attempts++; return xhsFeeds() }, { enabled: false })
  assert.equal((await service.execute(search, signal(), false)).sourceResults[0].error.code, 'NETWORK_DISABLED')
  const events = []
  await createResearchTool(service, signal(), e => events.push(e), true).handler(search, {})
  assert.equal(events.find(e => e.type === 'channel_recovery').card.state, 'not_configured')
  assert.equal(attempts, 0)
})

test('legacy OpenCLI binding never claims that the independent MCP is authenticated', async t => {
  const { service, profile } = await fixture(t, undefined, { enabled: false })
  await mkdir(join(profile, 'research'), { recursive: true })
  await writeFile(join(profile, 'research/connection.json'), JSON.stringify({ version: 1, profileId: 'old-browser' }))
  const channel = (await service.status()).channels.find(c => c.source === 'xiaohongshu')
  assert.equal(channel.state, 'not_configured')
  assert.equal(channel.profileId, undefined)
  await assert.rejects(service.command({ method: 'bind', source: 'xiaohongshu', profileId: 'old-browser' }), { code: 'BAD_INPUT' })
})

test('MCP cooldown persists through reconnect without extending expiry', async t => {
  let attempts = 0
  const { service, profile, xhs } = await fixture(t, async () => { attempts++; throw xhsError('操作频繁，限流') })
  const first = await service.execute(search, signal())
  const expiry = first.sourceResults[0].error.retryAfter
  await service.command({ method: 'disconnect', source: 'xiaohongshu' })
  await service.command({ method: 'login', source: 'xiaohongshu' })
  const again = await service.execute(search, signal())
  assert.equal(again.sourceResults[0].error.retryAfter, expiry)
  assert.equal(attempts, 1)
  assert.equal(JSON.parse(await readFile(join(profile, 'research/connection.json'), 'utf8')).channels.xiaohongshu.retryAfter, expiry)
  assert.equal((await xhs.status()).enabled, true)
})

test('SDK trace redacts MCP access parameters and keeps useful content', () => {
  const value = { xsec_token: 'secret-a', nested: [{ xsecToken: 'secret-b', title: '真实标题' }], text: '{"xsecToken":"secret-c","title":"结果"}', url: 'https://www.xiaohongshu.com/explore/a?xsec_token=secret-d&xsec_source=pc' }
  const result = JSON.stringify(safeXhsTrace(value))
  assert.doesNotMatch(result, /secret-[abcd]/)
  assert.match(result, /真实标题/)
  assert.equal(value.xsec_token, 'secret-a', 'redaction never modifies the model input')
})

test('HTTP MCP gateway serializes SDK and research calls, filters tools, forwards writes and rejects unwanted actions', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-http-'))
  let active = 0, maxActive = 0
  const writes = []
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer private-local-token')
    let text = ''; for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    let result
    if (body.method === 'tools/list') result = { tools: [...XHS_AGENT_TOOLS, 'delete_cookies', 'like_feed'].map(name => ({ name, inputSchema: { type: 'object' } })) }
    else if (body.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock-xhs', version: '1' } }
    else {
      active++; maxActive = Math.max(active, maxActive)
      await new Promise(resolve => setTimeout(resolve, 20))
      writes.push(body.params)
      result = { content: [{ type: 'text', text: '提交成功' }] }
      active--
    }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const runtime = createXhsRuntime(profile, { endpoint: 'http://127.0.0.1:' + server.address().port, token: 'private-local-token' })
  t.after(async () => { await runtime.dispose(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(profile, { recursive: true, force: true }) })
  assert.equal(await runtime.agentConfig(), undefined, 'not configured means no second MCP')
  await runtime.connect()
  const [config, secondConfig] = await Promise.all([runtime.agentConfig(), runtime.agentConfig()])
  assert.equal(config.url, secondConfig.url, 'concurrent conversations share one gateway')
  async function rpc(method, params) {
    const response = await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return response.json()
  }
  const tools = await rpc('tools/list', {})
  assert.ok(tools.result.tools.some(t => t.name === 'publish_content'))
  assert.ok(!tools.result.tools.some(t => t.name === 'delete_cookies'))
  await Promise.all([rpc('tools/call', { name: 'publish_content', arguments: { title: '测试', content: '测试正文', images: ['C:/fixtures/test.png'] } }), runtime.call('search_feeds', { keyword: '咖啡机' })])
  assert.equal(maxActive, 1)
  assert.equal(writes.find(w => w.name === 'publish_content').arguments.title, '测试')
  runtime.rememberReference('opaque-ref', 'https://www.xiaohongshu.com/explore/note-1?xsec_token=PRIVATE_FROM_RESEARCH')
  await rpc('tools/call', { name: 'reply_comment_in_feed', arguments: { feed_id: 'opaque-ref', xsec_token: 'opaque-ref', comment_id: 'c1', content: '回复' } })
  const reply = writes.find(w => w.name === 'reply_comment_in_feed').arguments
  assert.equal(reply.feed_id, 'note-1')
  assert.equal(reply.xsec_token, 'PRIVATE_FROM_RESEARCH')
  assert.equal((await rpc('tools/call', { name: 'reply_comment_in_feed', arguments: { feed_id: 'wrong-note', xsec_token: 'opaque-ref' } })).result.isError, true)
  assert.equal((await rpc('tools/call', { name: 'delete_cookies' })).result.isError, true)
  assert.equal((await rpc('tools/call', { name: 'publish_content', arguments: { products: ['自动首选'] } })).result.isError, true)
  await runtime.disconnect()
  assert.equal((await rpc('tools/call', { name: 'publish_content' })).result.isError, true)
  assert.equal(await runtime.agentConfig(), undefined)
  assert.equal((await fetch(config.url)).status, 403)
})

test('QR and login checks never claim success from a missing or malformed marker', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-qr-'))
  let loggedIn = false
  const runtime = createXhsRuntime(profile, { endpoint: 'http://127.0.0.1:1', fetch: async (_url, init) => {
    const body = JSON.parse(init.body)
    const content = body.params.name === 'get_login_qrcode' ? [{ type: 'image', mimeType: 'image/png', data: 'QR_PIXELS' }] : [{ type: 'text', text: loggedIn ? '✅ 已登录\n用户名: 店主' : '无法确定' }]
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content } }), { headers: { 'Content-Type': 'application/json' } })
  } })
  t.after(async () => { await runtime.dispose(); await rm(profile, { recursive: true, force: true }) })
  await runtime.login()
  assert.match((await runtime.status()).loginQrCode, /^data:image\/png;base64,/)
  assert.equal(await runtime.check(), 'unknown')
  loggedIn = true
  assert.equal(await runtime.check(), 'ready')
  assert.equal((await runtime.status()).loginQrCode, undefined)
  const saved = await readFile(join(profile, 'research/xiaohongshu-mcp/connection.json'), 'utf8')
  assert.doesNotMatch(saved, /QR_PIXELS|店主/)
})

test('cancelled queued research never starts later or lets a third operation overlap', async t => {
  const queries = []
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const begin = new Promise(resolve => { started = resolve })
  const { service } = await fixture(t, async (_name, args) => {
    queries.push(args.keyword)
    if (args.keyword === 'first') { started(); await gate }
    return xhsFeeds()
  })
  const first = service.execute({ ...search, query: 'first' }, signal())
  await begin
  const controller = new AbortController()
  const second = service.execute({ ...search, query: 'cancelled' }, controller.signal)
  const rejected = assert.rejects(second, { code: 'CANCELLED' })
  const third = service.execute({ ...search, query: 'third' }, signal())
  controller.abort()
  await rejected
  assert.deepEqual(queries, ['first'])
  await assert.rejects(service.command({ method: 'disconnect', source: 'xiaohongshu' }), { code: 'BUSY' })
  release(); await Promise.all([first, third])
  assert.deepEqual(queries, ['first', 'third'])
})

test('native MCP rate limit blocks further writes and survives disconnect and restart', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-cooldown-'))
  let calls = 0
  const options = { endpoint: 'http://127.0.0.1:1', fetch: async () => {
    calls++
    return new Response(JSON.stringify({ result: { isError: true, content: [{ type: 'text', text: '操作频繁，限流' }] } }))
  } }
  const first = createXhsRuntime(profile, options)
  const second = createXhsRuntime(profile, options)
  t.after(async () => { await first.dispose(); await second.dispose(); await rm(profile, { recursive: true, force: true }) })
  await first.connect()
  await assert.rejects(first.call('publish_content', {}), { code: 'RATE_LIMITED' })
  const expiry = (await first.status()).retryAfter
  await first.disconnect(); await second.connect()
  await assert.rejects(second.call('publish_content', {}), { code: 'RATE_LIMITED' })
  assert.equal(calls, 1)
  assert.equal((await second.status()).retryAfter, expiry)
})

test('QR timeout is bounded, reports login context and releases the operation for retry', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-timeout-'))
  let calls = 0
  const runtime = createXhsRuntime(profile, { endpoint: 'http://127.0.0.1:1', loginTimeout: 20, fetch: async (_url, init) => {
    calls++
    if (calls > 1) return new Response(JSON.stringify({ result: { content: [{ type: 'image', mimeType: 'image/png', data: 'QR' }] } }))
    return new Promise((resolve, reject) => {
      const safety = setTimeout(() => reject(new Error('request was not aborted')), 1000)
      init.signal.addEventListener('abort', () => { clearTimeout(safety); reject(init.signal.reason) }, { once: true })
    })
  } })
  t.after(async () => { await runtime.dispose(); await rm(profile, { recursive: true, force: true }) })
  await assert.rejects(runtime.login(), error => error.code === 'TIMEOUT' && /二维码超时/.test(error.message) && !/写入.*待核实/.test(error.message))
  assert.equal((await runtime.status()).connectionPhase, 'failed')
  await runtime.login()
  assert.equal((await runtime.status()).connectionPhase, 'waiting_scan')
})

test('cancel connection interrupts a hung QR request and unblocks service management', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dianzhi-xhs-cancel-'))
  let entered
  const started = new Promise(resolve => { entered = resolve })
  const runtime = createXhsRuntime(profile, { endpoint: 'http://127.0.0.1:1', fetch: async (_url, init) => {
    entered()
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
  } })
  const service = createResearchService(profile, { xhs: runtime, run: async () => { throw Error('no bridge') } })
  t.after(async () => { await service.dispose(); await rm(profile, { recursive: true, force: true }) })
  const connecting = service.command({ method: 'login', source: 'xiaohongshu' })
  const rejected = assert.rejects(connecting, { code: 'CANCELLED' })
  await started
  const live = (await service.status()).channels.find(c => c.source === 'xiaohongshu')
  assert.equal(live.connectionPhase, 'starting_browser')
  await service.command({ method: 'cancelConnection', source: 'xiaohongshu' })
  await rejected
  assert.equal((await runtime.status()).connectionPhase, 'cancelled')
  await service.command({ method: 'disconnect', source: 'xiaohongshu' })
})

