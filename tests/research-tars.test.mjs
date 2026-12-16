import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'
import { createTarsPageRunner, tarsModel } from '../desktop-dist/research-tars-runtime.mjs'
import { executeTarsAction, assertTarsPage } from '../desktop-dist/research-tars-tools.mjs'
import { researchXianyu } from '../desktop-dist/research-xianyu.mjs'
import { researchSuning } from '../desktop-dist/research-suning.mjs'
import { ResearchError } from '../desktop-dist/research-runtime.mjs'
import { readFile } from 'node:fs/promises'

let browser, context
test.before(async () => {
  browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
  context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1000, height: 700 } })
})
test.after(async () => { await browser?.close() })
const signal = () => AbortSignal.timeout(15000)
async function pageFor(t, html, url = 'https://www.goofish.com/') {
  const page = await context.newPage()
  await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto(url)
  t.after(() => page.close())
  return page
}
async function gateway(t, handler) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(data)
    const message = await handler(data, requests.length, res)
    if (!message || res.destroyed) return
    if (data.stream) {
      res.setHeader('Content-Type', 'text/event-stream')
      const delta = { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((tool, index) => ({ ...tool, index })) } : {}) }
      res.end('data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'gpt-4o', choices: [{ index: 0, delta, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    } else {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ id: 'test', object: 'chat.completion', created: 1, model: 'gpt-4o', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  return { requests, env: { SHOP_TARS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, SHOP_TARS_API_KEY: 'test-only-key', SHOP_TARS_MODEL: 'gpt-4o' } }
}
const call = args => ({ content: null, tool_calls: [{ id: 'action', type: 'function', function: { name: 'browser_action', arguments: JSON.stringify(args) } }] })

test('gateway configuration is explicit and normalizes only the shared gateway fallback', () => {
  assert.throws(() => tarsModel({}), e => e.code === 'NEED_SETUP')
  for (const base of ['https://example.com', 'https://example.com/v1/']) {
    assert.equal(tarsModel({ ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: 'secret', CLAUDE_MODEL: 'vision' }).baseURL, 'https://example.com/v1')
  }
  assert.equal(tarsModel({ SHOP_TARS_BASE_URL: 'https://example.com/custom/', SHOP_TARS_API_KEY: 'secret', SHOP_TARS_MODEL: 'vision' }).baseURL, 'https://example.com/custom')
  assert.throws(() => tarsModel({ SHOP_TARS_BASE_URL: 'https://user:password@example.com', SHOP_TARS_API_KEY: 'secret', SHOP_TARS_MODEL: 'vision' }))
})

test('official Tarko loop receives screenshot and DOM, operates same page, and emits bounded trace metadata', async t => {
  const page = await pageFor(t, '<button onclick="this.textContent=\'已展开\'">展开全文</button>')
  const gw = await gateway(t, async (_data, index) => index === 1 ? call({ action: 'dom_click', label: '展开全文' }) : { content: '完成' })
  const events = []
  const run = createTarsPageRunner({ env: gw.env, emit: event => events.push(event) })
  await run({ page, source: 'xianyu', input: { action: 'read', kind: 'product', sources: ['xianyu'] }, signal: signal(),
    observe: async () => ({ count: (await page.locator('button').innerText()) === '已展开' ? 1 : 0, ready: false, empty: false }) })
  assert.equal(await page.locator('button').innerText(), '已展开')
  assert.equal(gw.requests.length, 2)
  const parts = gw.requests[0].messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  assert.ok(parts.some(p => p.type === 'image_url' && p.image_url.url.startsWith('data:image/jpeg;base64,')))
  assert.ok(parts.some(p => p.type === 'text' && p.text.includes('展开全文')))
  assert.deepEqual(gw.requests[0].tools.map(tool => tool.function.name), ['browser_action'])
  assert.ok(events.some(e => e.tool === 'research_browser_action' && e.type === 'tool_result' && e.ok))
  assert.doesNotMatch(JSON.stringify(events), /test-only-key|data:image|base64/)
})

test('visual coordinates and DOM clicks share the same current page; purchase and login fields cannot be operated', async t => {
  const page = await pageFor(t, '<button onclick="this.textContent=\'展开成功\'">展开全文</button><button>立即购买</button><input type="password" id="search-password">')
  const box = await page.getByText('展开全文', { exact: true }).boundingBox()
  await executeTarsAction(page, { action: 'click', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }, undefined, signal())
  assert.equal(await page.locator('button').first().innerText(), '展开成功')
  await assert.rejects(executeTarsAction(page, { action: 'dom_click', label: '立即购买' }, undefined, signal()), e => e.code === 'BAD_INPUT')
  const password = await page.locator('input').boundingBox()
  await assert.rejects(executeTarsAction(page, { action: 'search', x: Math.round(password.x + 5), y: Math.round(password.y + 5) }, 'test', signal()), e => e.code === 'BAD_INPUT')
  await assert.rejects(executeTarsAction(page, { action: 'click', x: 10000, y: 10000 }, undefined, signal()))
})

test('search enters only original program query and rejects model text or arbitrary scripts', async t => {
  const page = await pageFor(t, '<input type="search" placeholder="搜索商品" onkeydown="if(event.key===\'Enter\')document.title=this.value">')
  const box = await page.locator('input').boundingBox()
  await executeTarsAction(page, { action: 'search', x: Math.round(box.x + 8), y: Math.round(box.y + 8) }, '商用制冰机', signal())
  assert.equal(await page.title(), '商用制冰机')
  await assert.rejects(executeTarsAction(page, { action: 'search', x: 10, y: 10, text: 'evil' }, 'test', signal()))
  await assert.rejects(executeTarsAction(page, { action: 'evaluate', script: 'document.cookie' }, undefined, signal()))
})

test('platform gates stop before a screenshot or model request and preserve error classification', async t => {
  const page = await pageFor(t, '<h1>需要登录</h1>')
  const gw = await gateway(t, async () => ({ content: '不应到达' }))
  for (const code of ['NEED_LOGIN', 'PLATFORM_BLOCKED', 'RATE_LIMITED']) {
    await assert.rejects(createTarsPageRunner({ env: gw.env })({ page, source: 'xianyu', input: { action: 'search', sources: ['xianyu'] }, signal: signal(), observe: async () => { throw new ResearchError(code, '平台限制') } }), e => e.code === code)
  }
  assert.equal(gw.requests.length, 0)
})

test('caller cancellation interrupts an in-flight model request and never executes a late action', async t => {
  const page = await pageFor(t, '<button onclick="document.title=\'clicked\'">展开全文</button>')
  const controller = new AbortController()
  const gw = await gateway(t, async (_data, _index, res) => {
    controller.abort()
    return call({ action: 'dom_click', label: '展开全文' })
  })
  await assert.rejects(createTarsPageRunner({ env: gw.env })({ page, source: 'xianyu', input: { action: 'read', sources: ['xianyu'] }, signal: controller.signal, observe: async () => ({ count: 0, ready: false, empty: false }) }), e => e.code === 'CANCELLED')
  assert.notEqual(await page.title(), 'clicked')
})

test('timeout and invalid model actions fail without leaking credentials', async t => {
  const page = await pageFor(t, '<button>立即购买</button>')
  const gw = await gateway(t, async () => call({ action: 'dom_click', label: '立即购买' }))
  const task = { page, source: 'xianyu', input: { action: 'read', sources: ['xianyu'] }, signal: signal(), observe: async () => ({ count: 0, ready: false, empty: false }) }
  await assert.rejects(createTarsPageRunner({ env: gw.env })(task), e => e.code === 'BAD_INPUT' && !e.message.includes('test-only-key'))
  const slow = await gateway(t, async () => undefined)
  await assert.rejects(createTarsPageRunner({ env: slow.env, timeoutMs: 300 })(task), e => e.code === 'TIMEOUT')
})

test('repeated non-progressing actions stop rather than looping until the time budget', async t => {
  const page = await pageFor(t, '<main>加载中</main>')
  const gw = await gateway(t, async () => call({ action: 'scroll', direction: 'down' }))
  await assert.rejects(createTarsPageRunner({ env: gw.env })({ page, source: 'xianyu', input: { action: 'search', sources: ['xianyu'] }, signal: signal(), observe: async () => ({ count: 0, ready: false, empty: false }) }), e => e.code === 'UPSTREAM_BROKEN')
  assert.ok(gw.requests.length <= 4)
})

test('runtime rejects cross-channel page ownership', async t => {
  const page = await pageFor(t, '<main>other site</main>')
  assert.throws(() => assertTarsPage(page, 'suning'), e => e.code === 'UPSTREAM_BROKEN')
})

test('an invalid first action cancels later actions from the same model batch', async t => {
  const page = await pageFor(t, '<button onclick="document.title=\'clicked\'">展开全文</button>')
  const gw = await gateway(t, async () => ({ content: null, tool_calls: [
    { id: 'bad', type: 'function', function: { name: 'browser_action', arguments: JSON.stringify({ action: 'dom_click', label: '立即购买' }) } },
    { id: 'late', type: 'function', function: { name: 'browser_action', arguments: JSON.stringify({ action: 'dom_click', label: '展开全文' }) } },
  ] }))
  await assert.rejects(createTarsPageRunner({ env: gw.env })({ page, source: 'xianyu', input: { action: 'read', sources: ['xianyu'] }, signal: signal(), observe: async () => ({ count: 0, ready: false, empty: false }) }), e => e.code === 'BAD_INPUT')
  assert.notEqual(await page.title(), 'clicked')
})

test('Xianyu adapter uses TARS instead of candidate decisions and preserves validated product facts', async t => {
  const item = '<a href="https://www.goofish.com/item?id=123"><div class="main-title--test">制冰机</div><div class="price-wrap--test">¥100</div></a>'
  const page = await pageFor(t, '<main>' + item + '</main>', 'https://www.goofish.com/search?q=test')
  const result = await researchXianyu({ action: 'search', kind: 'product', sources: ['xianyu'], query: 'test', limit: 1 }, {
    browser: { withPage: (_signal, fn) => fn(page) }, signal: signal(), settleMs: 1,
    ref: () => 'ref', decide: () => { throw Error('legacy must not run') },
    tars: async task => { assert.equal(task.page, page); await page.goto('https://www.goofish.com/search?q=test'); const state = await task.observe(); assert.equal(state.count, 1) },
  })
  assert.equal(result.items[0].productId, '123')
  assert.equal(result.items[0].price.text, '¥100')
})

test('Suning TARS observation still rejects an intervening verification gate', async t => {
  const html = await readFile(new URL('./fixtures/research-suning-product.html', import.meta.url), 'utf8')
  const page = await pageFor(t, html, 'https://product.suning.com/0000000000/11949597130.html')
  await assert.rejects(researchSuning({ action: 'read', kind: 'product', sources: ['suning'] }, {
    browser: { withPage: (_signal, fn) => fn(page) }, signal: signal(), settleMs: 1,
    target: 'https://product.suning.com/0000000000/11949597130.html', ref: () => 'ref',
    tars: async task => { await page.setContent('<title>安全验证</title><h1>安全验证</h1>'); await task.observe() },
  }), e => e.code === 'PLATFORM_BLOCKED')
})

test('Xianyu details are not marked ready while an expand control still hides text', async t => {
  const page = await pageFor(t, '<section class="item-main--test"><h1>制冰机</h1><div class="item-desc--test">已见描述</div><button onclick="document.querySelector(\'.item-desc--test\').textContent+=\' 隐藏的完整规格\';this.remove()">展开全文</button></section>', 'https://www.goofish.com/item?id=123')
  const result = await researchXianyu({ action: 'read', kind: 'product', sources: ['xianyu'] }, {
    browser: { withPage: (_signal, fn) => fn(page) }, signal: signal(), settleMs: 1,
    target: 'https://www.goofish.com/item?id=123', ref: () => 'ref',
    tars: async task => {
      assert.equal((await task.observe()).ready, false)
      await executeTarsAction(page, { action: 'dom_click', label: '展开全文' }, undefined, signal())
      assert.equal((await task.observe()).ready, true)
    },
  })
  assert.match(result.items[0].text, /隐藏的完整规格/)
})
