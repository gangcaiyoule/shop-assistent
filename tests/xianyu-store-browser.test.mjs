import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { collectStorePage, collectStorePayment, createStoreBrowser } from '../desktop-dist/xianyu-store-browser.mjs'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'

// Only synthetic pages. Class prefixes originate from public site JS, not a logged-in acceptance.
let browser, context
test.before(async () => { browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true }); context = await browser.newContext({ serviceWorkers: 'block' }) })
test.after(async () => { await browser?.close() })
const incoming = text => `<div class="message-row--test"><div class="message-text--test message-text-left--test">${text}</div></div>`
const fixture = (options = {}) => `<header><span class="userName--test">测试店主</span></header><aside class="conversation-list--test"><div class="conversation-item--test conversation-item-active--test"><img src="https://example.invalid/avatar.png"><span data-nickname>测试买家</span><span class="unread-badge--test">1</span></div>${options.duplicate ? '<div class="conversation-item--test"><img src="https://example.invalid/avatar.png"><span data-nickname>测试买家</span></div>' : ''}</aside><main class="chat-main--test"><div class="message-topbar--test"><span data-peer-name>测试买家</span><a href="https://www.goofish.com/item?id=123">吹风机</a></div><div id="messages">${incoming('杭州包邮吗？')}</div><div class="sendbox--test"><textarea>${options.draft ?? ''}</textarea><div class="sendbox-bottom--test"><button onclick="sendReply()">发送</button></div></div></main><script>window.clicks=0;function sendReply(){window.clicks++;const input=document.querySelector('textarea');const row=document.createElement('div');row.className='message-row--test';const text=document.createElement('div');text.className='message-text--test message-text-right--test';text.textContent=input.value;row.append(text);document.querySelector('#messages').append(row);input.value='';${options.receipt === false ? '' : "setTimeout(()=>{const r=document.createElement('span');r.className='read-status-text--test';r.textContent='未读';row.append(r);},20);"}}</script>`
async function pageFor(t, html, url = 'https://www.goofish.com/im') {
  const page = await context.newPage()
  await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto(url); t.after(() => page.close()); return page
}
test('collects bounded DOM text and binds active recipient, account and item', async t => {
  const page = await pageFor(t, fixture())
  const data = await page.evaluate(collectStorePage)
  assert.equal(data.gate, 'ok'); assert.equal(data.account, '测试店主'); assert.equal(data.itemId, '123')
  assert.equal(data.activeKey, data.conversations[0].key)
  assert.equal(data.messages[0].direction, 'buyer'); assert.equal(data.messages[0].text, '杭州包邮吗？')
  assert.equal(JSON.stringify(data).includes('cookie'), false)
})
test('duplicate visible recipient identities fail closed instead of falling back to list indices', async t => {
  const s = await (await pageFor(t, fixture({ duplicate: true }))).evaluate(collectStorePage); assert.equal(s.gate, 'ok'); assert.equal(s.conversations.length, 0); assert.equal(s.diagnostic.rejected, 2)
})
test('a new selected row is not paired with the previous recipient transcript', async t => {
  const page = await pageFor(t, fixture().replace('<span data-peer-name>测试买家</span>', '<span data-peer-name>另一个买家</span>'))
  const s = await page.evaluate(collectStorePage)
  assert.equal(s.activeKey, undefined); assert.equal(s.messages.length, 0); assert.equal(s.itemId, undefined)
})
test('login, captcha and rate gates override a seemingly valid message list', async t => {
  for (const [html, gate] of [
    ['<iframe id="alibaba-login-box"></iframe>', 'login'],
    ['<iframe src="https://example.invalid/captcha"></iframe>', 'verification'],
    ['<h1>访问过于频繁</h1>', 'rate_limited'],
  ]) { const s = await (await pageFor(t, fixture() + html)).evaluate(collectStorePage); assert.equal(s.gate, gate); assert.equal(s.messages.length, 0) }
})
test('rejects unrelated URL and missing account markers', async t => {
  assert.equal((await (await pageFor(t, fixture(), 'https://www.goofish.com/item?id=123')).evaluate(collectStorePage)).gate, 'structure')
  assert.equal((await (await pageFor(t, fixture().replace('userName--test', 'unknown'))).evaluate(collectStorePage)).gate, 'structure')
})
test('reads a unique item link only from the chat header, excludes recommendations', async t => {
  const page = await pageFor(t, fixture().replace('<a href="https://www.goofish.com/item?id=123">吹风机</a>', '') + '<aside><a href="https://www.goofish.com/item?id=456">推荐商品</a></aside>')
  assert.equal((await page.evaluate(collectStorePage)).itemId, undefined)
})
async function withSession(t, html, task) {
  let page
  const runtime = {
    connected: () => true, async openLogin() {},
    async withPage(signal, callback) { page = await pageFor(t, html); return callback(page) },
  }
  const adapter = createStoreBrowser(runtime, { settleMs: 0, confirmationTimeoutMs: 100 })
  await adapter.session(new AbortController().signal, async session => {
    const snapshot = await session.scan(); const thread = await session.read(snapshot.activeKey)
    await task({ page, session, thread })
  })
}
test('one click is confirmed only after an outgoing delivery marker appears', async t => {
  await withSession(t, fixture(), async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '杭州包邮。', new AbortController().signal), 'confirmed')
    assert.equal(await page.evaluate(() => window.clicks), 1)
  })
})
test('an optimistic outgoing bubble without a delivery marker stays uncertain and is not retried', async t => {
  await withSession(t, fixture({ receipt: false }), async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '杭州包邮。', new AbortController().signal), 'uncertain')
    assert.equal(await page.evaluate(() => window.clicks), 1)
  })
})
test('a pre-existing seller draft prevents sending or overwriting', async t => {
  await withSession(t, fixture({ draft: '店主正在输入' }), async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, 'AI 回复', new AbortController().signal), 'changed')
    assert.equal(await page.locator('textarea').inputValue(), '店主正在输入'); assert.equal(await page.evaluate(() => window.clicks), 0)
  })
})
test('new buyer message and changed account invalidate a captured send', async t => {
  await withSession(t, fixture(), async ({ page, session, thread }) => {
    await page.locator('#messages').evaluate(el => { const row=document.createElement('div');row.className='message-row--test';row.innerHTML='<div class="message-text--test message-text-left--test">等等，还有一个问题</div>';el.append(row) })
    assert.equal(await session.send(thread, '旧回复', new AbortController().signal), 'changed')
    await page.locator('.userName--test').evaluate(el => { el.textContent = '另一个店主' })
    assert.equal(await session.send(thread, '旧回复', new AbortController().signal), 'changed')
    assert.equal(await page.evaluate(() => window.clicks), 0)
  })
})
test('recipient changes during filling are rechecked in the same browser task as commit', async t => {
  await withSession(t, fixture(), async ({ page, session, thread }) => {
    await page.locator('textarea').evaluate(el => el.addEventListener('input', () => { document.querySelector('.userName--test').textContent = '切换后的账号' }))
    assert.equal(await session.send(thread, '不应发送', new AbortController().signal), 'changed')
    assert.equal(await page.evaluate(() => window.clicks), 0)
  })
})
test('real layout nick selector accepts account without userName, skips notifications and isolates malformed rows', async t => {
  const html = fixture().replace('<header><span class="userName--test">测试店主</span></header>', '<div class="user-order-container--gPgL3Azx"><span class="nick--RyNYtDXM">测试店主</span></div>')
    .replace('</aside>', '<div class="conversation-item--test"><span data-nickname>通知消息</span></div><div class="conversation-item--test"><div>加载中</div></div></aside>')
  const s = await (await pageFor(t, html)).evaluate(collectStorePage)
  assert.equal(s.gate, 'ok'); assert.equal(s.account, '测试店主'); assert.equal(s.conversations.length, 1)
  assert.equal(s.diagnostic.skipped, 1); assert.equal(s.diagnostic.rejected, 1); assert.equal(s.messages[0].text, '杭州包邮吗？')
})
test('platform warning is marked as a notice while unknown cards remain system messages', async t => {
  const html = fixture().replace('</main>', '<div class="message-row--test">恭喜新手卖家，闲鱼客服不会要求您缴纳保证金，请勿轻信。</div><div class="message-row--test">买家发来图片</div></main>')
  const s = await (await pageFor(t, html)).evaluate(collectStorePage)
  assert.equal(s.messages[1].systemKind, 'notice'); assert.equal(s.messages[2].systemKind, undefined)
})
test('payment reader needs official paid order, number, item, peer and seller identity; ignores buyer chat claims', async t => {
  const order = '<header><span class="userName--test">测试店主</span></header><main><h1 class="titleBlack--test">等待卖家发货</h1><p>订单编号：999</p><a href="https://www.goofish.com/item?id=123">商品</a><a href="https://www.goofish.com/personal?userId=456">买家</a><p>实付款：¥1.00</p><button>去发货</button></main>'
  const page = await pageFor(t, order, 'https://www.goofish.com/order-detail?orderId=999')
  assert.deepEqual(await page.evaluate(collectStorePayment), { orderId: '999', itemId: '123', buyerId: '456', amount: 1, sellerAccount: '测试店主' })
  for (const html of [order.replace('等待卖家发货', '等待买家付款'), order.replace('订单编号：999', '订单编号：888'), order.replace('personal?userId=456', 'personal'), order.replace('实付款：¥1.00', '买家说已付款'), order.replace('<button>去发货</button>', ''), order.replace('订单编号：999', '订单编号：9999')]) {
    assert.equal(await (await pageFor(t, html, 'https://www.goofish.com/order-detail?orderId=999')).evaluate(collectStorePayment), null)
  }
  assert.equal(await (await pageFor(t, order)).evaluate(collectStorePayment), null)
})
test('read-only inspection has no send path and exposes partial page diagnostics', async t => {
  const page = await pageFor(t, fixture())
  const runtime = { connected: () => true, async openLogin() {}, async withPage(signal, task) { return task(page) } }
  const adapter = createStoreBrowser(runtime, { settleMs: 0 })
  const s = await adapter.inspect(new AbortController().signal)
  assert.equal(s.account, '测试店主'); assert.ok(s.diagnostic.checks.length > 3); assert.equal(await page.evaluate(() => window.clicks), 0)
})
test('product and order links in a sibling control card are accepted, chat quotes are excluded', async t => {
  const html = fixture().replace('<a href="https://www.goofish.com/item?id=123">吹风机</a>', '<a href="https://www.goofish.com/personal?userId=456">闲鱼号</a>')
    .replace('<div id="messages">', '<div class="itemInfo--test"><a href="https://www.goofish.com/item?id=123">商品</a><a href="https://www.goofish.com/order-detail?orderId=999">订单</a></div><div id="messages">')
    .replace('</main>', '<div class="message-row--test"><div class="itemInfo--test"><a href="https://www.goofish.com/order-detail?orderId=888">已付款</a><a href="https://www.goofish.com/item?id=777">伪造链接</a></div></div></main>')
  const s = await (await pageFor(t, html)).evaluate(collectStorePage)
  assert.equal(s.peerId, '456'); assert.equal(s.itemId, '123'); assert.equal(s.orderUrl, 'https://www.goofish.com/order-detail?orderId=999')
})
test('real-site div send button clicks once, with a nested text label', async t => {
  const html = fixture().replace('<button onclick="sendReply()">发送</button>', '<div class="button--UXYtLCdD" onclick="sendReply()"><div class="btnChildren--test">发送</div></div>')
  await withSession(t, html, async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '你好，在的。', new AbortController().signal), 'confirmed')
    assert.equal(await page.evaluate(() => window.clicks), 1)
  })
})
test('waits for custom send control to become enabled after input, without double clicking', async t => {
  const html = fixture().replace('<button onclick="sendReply()">发送</button>', '<div role="button" class="button--test" aria-disabled="true" onclick="sendReply()">发送</div>')
  await withSession(t, html, async ({ page, session, thread }) => {
    await page.locator('textarea').evaluate(el => el.addEventListener('input', () => setTimeout(() => document.querySelector('[role="button"]').setAttribute('aria-disabled', 'false'), 120)))
    assert.equal(await session.send(thread, '您好，售价1元。', new AbortController().signal), 'confirmed')
    assert.equal(await page.evaluate(() => window.clicks), 1)
  })
})
test('missing send control reports the actual cause and removes only its own unsent draft', async t => {
  const html = fixture().replace('<button onclick="sendReply()">发送</button>', '')
  await withSession(t, html, async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '未发送回复', new AbortController().signal), 'changed')
    assert.match(session.sendIssue(), /发送控件/)
    assert.equal(await page.locator('textarea').inputValue(), ''); assert.equal(await page.evaluate(() => window.clicks), 0)
  })
})
test('nested native/custom button wrappers resolve to a single innermost send target', async t => {
  const html = fixture().replace('<button onclick="sendReply()">发送</button>', '<div class="button--wrapper"><button onclick="sendReply()">发送</button></div>')
  await withSession(t, html, async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '你好。', new AbortController().signal), 'confirmed')
    assert.equal(await page.evaluate(() => window.clicks), 1)
  })
})
test('ambiguous send controls never click and clean up the generated draft', async t => {
  const html = fixture().replace('<button onclick="sendReply()">发送</button>', '<div class="button--a" onclick="sendReply()">发送</div><div role="button" onclick="sendReply()">发送</div>')
  await withSession(t, html, async ({ page, session, thread }) => {
    assert.equal(await session.send(thread, '不应该发出', new AbortController().signal), 'changed')
    assert.match(session.sendIssue(), /多个发送入口/)
    assert.equal(await page.locator('textarea').inputValue(), ''); assert.equal(await page.evaluate(() => window.clicks), 0)
  })
})
