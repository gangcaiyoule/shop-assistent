import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { collectXianyuPage, researchXianyu } from '../desktop-dist/research-xianyu.mjs'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'
import { createResearchPlaywright } from '../desktop-dist/research-playwright.mjs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'

// Synthetic fixtures, using class prefixes observed on the public website.
// No platform traffic or real credentials are used by this suite.
let browser, context
test.before(async () => {
  browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
  context = await browser.newContext({ serviceWorkers: 'block' })
})
test.after(async () => { await browser?.close() })
const item = (id, name, price = '¥ 1 .50') => `<a href="https://www.goofish.com/item?id=${id}&spm=tracking"><div class="main-title--test">${name}</div><div class="price-wrap--test">${price}</div><div class="seller-text--test">测试卖家</div></a>`
const search = `<main>${item('123', '测试制冰机')}${item('123', '重复商品')}${item('456', '测试咖啡机', '面议')}<h2>猜你喜欢</h2>${item('789', '推荐商品')}</main>`
const detail = `<main><section class="item-main--test"><h1>测试制冰机</h1><div class="item-price--test">¥ 1500</div><div class="item-desc--test">九成新，220V，仅自提，需核实压缩机状态。</div><div class="delivery--test">运费另计</div><button onclick="document.querySelector('.item-desc--test').innerText+=' 配件齐全';this.remove()">展开全文</button></section><aside>${item('789', '推荐商品', '¥ 1')}</aside></main>`
async function pageFor(t, html, url = 'https://www.goofish.com/search?q=test') {
  const page = await context.newPage()
  await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto(url)
  t.after(() => page.close())
  return page
}
const collect = (page, task = 'search', expected = 'test') => page.evaluate('(' + collectXianyuPage.toString() + ')(' + JSON.stringify(task) + ',' + JSON.stringify(expected) + ',20)')

test('search binds title and price to the same item, deduplicates and excludes recommendations', async t => {
  const page = await pageFor(t, search)
  const data = await collect(page)
  assert.deepEqual(data.products.map(row => row.id), ['123', '456'])
  assert.equal(data.products[0].priceText, '¥1.50')
  assert.equal(data.products[1].priceText, undefined)
  assert.equal(data.products[0].url, 'https://www.goofish.com/item?id=123')
  assert.equal((await collect(page, 'search', 'different')).gate, 'unexpected')
})

test('login/verification overlays override empty markers and unrelated recommendation cards', async t => {
  for (const [html, gate] of [
    ['<iframe id="alibaba-login-box" src="https://passport.goofish.com/mini_login.htm"></iframe>', 'login'],
    ['<iframe src="https://h5api.m.goofish.com/punish?action=captcha"></iframe>', 'verification'],
    ['<h1>访问过于频繁</h1>', 'rate_limited'],
    ['<h1>网络不见了</h1>', 'broken'],
  ]) {
    const data = await collect(await pageFor(t, html + '<main>小闲鱼没有找到你想要的宝贝' + item('1', '推荐') + '</main>'))
    assert.equal(data.gate, gate)
    assert.equal(data.products.length, 0)
    assert.equal(data.emptyConfirmed, false)
  }
  const data = await collect(await pageFor(t, '<main>小闲鱼没有找到你想要的宝贝<h2>猜你喜欢</h2>' + item('1', '推荐') + '</main>'))
  assert.equal(data.emptyConfirmed, true)
  assert.equal(data.products.length, 0)
  assert.equal((await collect(await pageFor(t, '<main>加载中</main>'))).emptyConfirmed, false)
})

test('detail reads only the requested item and never borrows recommendation prices', async t => {
  const page = await pageFor(t, detail, 'https://www.goofish.com/item?id=123')
  const data = await collect(page, 'read', '123')
  assert.equal(data.products[0].title, '测试制冰机')
  assert.equal(data.products[0].priceText, '¥1500')
  assert.match(data.products[0].text, /九成新/)
  assert.equal(data.products[0].conditions, '运费另计')
  assert.equal(data.candidates[0].action, 'expand')
  assert.equal((await collect(page, 'read', '456')).gate, 'unexpected')
})

function runtime(html, home = '<input class="search-input--test" onkeydown="if(event.key===\'Enter\')location.href=\'/search?q=\'+encodeURIComponent(this.value)">') {
  return { async withPage(signal, task) {
    const page = await context.newPage()
    const close = () => { void page.close() }
    signal.addEventListener('abort', close, { once: true })
    await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: new URL(route.request().url()).pathname === '/' ? home : html }))
    try { return await task(page) } finally { signal.removeEventListener('abort', close); await page.close() }
  } }
}
const options = (html, extra = {}) => ({ browser: runtime(html), signal: new AbortController().signal, ref: url => url, settleMs: 250, ...extra })

test('AI chooses search input, program types the original query and returns validated evidence', async () => {
  const observations = []
  const result = await researchXianyu({ action: 'search', kind: 'product', query: 'test', limit: 2 }, options(search, { decide: async observation => {
    observations.push(observation)
    assert.equal(observation.candidates[0].action, 'search')
    return { action: 'act', candidateId: observation.candidates[0].id }
  } }))
  assert.equal(result.returnedCount, 2)
  assert.equal(result.items[0].price.text, '¥1.50')
  assert.equal(observations.length, 1)
  assert.equal(result.completeness, 'partial')
  assert.match(result.warnings.join(), /成交价/)
})

test('AI may expand detail; arbitrary candidate IDs never execute', async () => {
  const input = { action: 'read', kind: 'product' }
  const opts = options(detail, { target: 'https://www.goofish.com/item?id=123', decide: async observation => ({ action: 'act', candidateId: observation.candidates[0].id }) })
  const result = await researchXianyu(input, opts)
  assert.match(result.items[0].text, /配件齐全/)
  await assert.rejects(researchXianyu(input, { ...opts, decide: async () => ({ action: 'act', candidateId: 'buy' }) }), { code: 'UPSTREAM_BROKEN' })
})

test('blank pages fail, cancellation closes the page, and visible login becomes NEED_LOGIN', async () => {
  const input = { action: 'search', kind: 'product', query: 'test' }
  await assert.rejects(researchXianyu(input, options('<main>加载中</main>')), { code: 'UPSTREAM_BROKEN' })
  await assert.rejects(researchXianyu(input, options('<iframe id="alibaba-login-box"></iframe>')), { code: 'NEED_LOGIN' })
  const controller = new AbortController()
  const pending = researchXianyu(input, options(search, { signal: controller.signal, settleMs: 5000 }))
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(pending, { code: 'CANCELLED' })
})

test('Xianyu persistent profile survives restart, remains separate from Suning and blocks foreign top-level navigation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-xianyu-runtime-'))
  const runtime = createResearchPlaywright(directory, { source: 'xianyu', headless: true, launch: async (...args) => {
    const context = await chromium.launchPersistentContext(...args)
    await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<main>合成页面</main>' }))
    return context
  } })
  try {
    await runtime.withPage(new AbortController().signal, async page => {
      await page.goto('https://www.goofish.com/')
      await page.context().addCookies([{ name: 'synthetic_session', value: 'SYNTHETIC_ONLY', domain: '.goofish.com', path: '/', secure: true, expires: Math.floor(Date.now() / 1000) + 3600 }])
      await assert.rejects(page.goto('https://www.jd.com/'))
    })
    assert.ok((await stat(join(directory, 'research', 'playwright', 'xianyu'))).isDirectory())
    await assert.rejects(stat(join(directory, 'research', 'playwright', 'suning')), { code: 'ENOENT' })
    await runtime.disconnect()
    await runtime.withPage(new AbortController().signal, async page => {
      assert.equal((await page.context().cookies('https://www.goofish.com/')).find(row => row.name === 'synthetic_session')?.value, 'SYNTHETIC_ONLY')
      assert.equal((await page.context().cookies('https://www.suning.com/')).length, 0)
    })
  } finally {
    await runtime.dispose()
    assert.equal(dirname(directory), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true })
  }
})
