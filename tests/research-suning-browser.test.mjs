import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'
import { collectSuningPage, researchSuning } from '../desktop-dist/research-suning.mjs'
import { createResearchPlaywright } from '../desktop-dist/research-playwright.mjs'
import { ResearchError } from '../desktop-dist/research-runtime.mjs'

// Synthetic fixtures only: every browser request is fulfilled locally.
const productUrl = 'https://product.suning.com/0000000000/11949597130.html'
const searchUrl = 'https://search.suning.com/test/'
const searchHtml = await readFile(new URL('./fixtures/research-suning-search.html', import.meta.url), 'utf8')
const productHtml = await readFile(new URL('./fixtures/research-suning-product.html', import.meta.url), 'utf8')
const clusterHtml = await readFile(new URL('./fixtures/research-suning-cluster-product.html', import.meta.url), 'utf8')
let browser, context
test.before(async () => {
  browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
  context = await browser.newContext({ serviceWorkers: 'block' })
})
test.after(async () => { await browser?.close() })
async function pageFor(t, html, url = productUrl) {
  const page = await context.newPage()
  await page.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto(url)
  t.after(() => page.close())
  return page
}
async function collect(page, action = 'read', limit = 5) {
  const data = await page.evaluate('(' + collectSuningPage.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(new URL(action === 'search' ? searchUrl : productUrl).pathname) + ',' + limit + ')')
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_COOKIE|SECRET|隐藏促销词/)
  return data
}

test('search binds each title/price to its card, preserves vendor identity, deduplicates, and rejects mismatched links', async (t) => {
  const page = await pageFor(t, searchHtml, searchUrl)
  await context.addCookies([{ name: 'test', value: 'PRIVATE_COOKIE', url: 'https://search.suning.com/' }])
  const data = await collect(page, 'search')
  assert.equal(data.gate, 'ok', 'a normal login header is not a login wall')
  assert.equal(data.products.length, 2)
  assert.equal(data.products[0].title, '测试制冰机')
  assert.equal(data.products[0].priceText, '¥8299.00')
  assert.match(data.products[0].priceConditions, /运费另计/)
  assert.equal(data.products[1].vendorId, '0071234567')
  assert.equal(data.products[1].priceText, undefined)
  assert.equal(data.products[1].shop, undefined)
  assert.equal((await collect(page, 'search', 1)).products.length, 1)
})

test('detail extracts target specs and price while leaving unknown data empty', async (t) => {
  const page = await pageFor(t, productHtml)
  let data = await collect(page)
  assert.equal(data.products[0].title, '测试制冰机 210冰格')
  assert.equal(data.products[0].specs['电压'], '220伏特')
  assert.equal(data.products[0].priceText, '¥8299.00')
  assert.equal(data.products[0].shop, '测试设备店')
  await page.setContent('<h1 id="itemDisplayName">测试商品</h1><section id="mainPrice">易购价 ¥8299.00 降价通知 加入会员，下单约返41.49元云钻 累计评价1000+</section>')
  assert.equal((await collect(page)).products[0].priceText, '¥8299.00', 'price containers can also contain cashback and review counts')
  await page.setContent('<h1 id="itemDisplayName">测试商品</h1><aside><span id="otherPrice">¥1</span></aside>')
  data = await collect(page)
  assert.equal(data.products[0].priceText, undefined)
  assert.equal(data.products[0].shop, undefined)
})

test('empty search requires an explicit empty marker and comments exclude unrelated page text', async (t) => {
  const page = await pageFor(t, '<title>苏宁搜索</title><div class="search-no-result">没有找到相关商品</div>', searchUrl)
  assert.equal((await collect(page, 'search')).emptyConfirmed, true)
  await page.setContent('<title>苏宁搜索</title><div id="product-list">加载中</div>')
  assert.equal((await collect(page, 'search')).loaded, false)
  const detail = await pageFor(t, productHtml)
  assert.equal((await collect(detail, 'comments')).loaded, false)
  await detail.getByText('评价（2）', { exact: true }).click()
  const data = await collect(detail, 'comments')
  assert.equal(data.comments.length, 2)
  assert.equal(data.comments[0].date, '2026-11-18')
  assert.equal(data.comments[1].rating, undefined)
  assert.equal(data.reportedTotal, '1000+')
  assert.doesNotMatch(JSON.stringify(data), /其他商品/)
  assert.equal(await detail.evaluate(() => window.purchaseClicked), undefined)
})

test('page gates distinguish login, verification, rate limit, missing and unexpected identities', async (t) => {
  const cases = [
    ['<title>用户登录</title>', 'https://passport.suning.com/ids/login', 'login'],
    ['<title>安全验证</title>', productUrl, 'verification'],
    ['<title>访问过于频繁</title>', productUrl, 'rate_limited'],
    ['<title>商品不存在</title>', productUrl, 'not_found'],
    [productHtml, 'https://product.suning.com/0000000000/999.html', 'unexpected'],
  ]
  for (const [html, url, gate] of cases) assert.equal((await collect(await pageFor(t, html, url))).gate, gate)
  const normal = await pageFor(t, productHtml + '<div id="captcha" hidden>安全验证</div>')
  assert.equal((await collect(normal)).gate, 'ok')
})

function adapterRuntime(html, extra = {}) {
  return {
    async withPage(signal, task) {
      const page = await context.newPage()
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.hostname === 'review.suning.com') return route.fulfill({ status: extra.reviewStatus ?? 200, contentType: 'application/json', body: '{}' })
        return route.fulfill({ status: extra.httpStatus ?? 200, contentType: 'text/html; charset=utf-8', body: html })
      })
      const cancel = () => { void page.close().catch(() => undefined) }
      signal.addEventListener('abort', cancel, { once: true })
      if (extra.destroyContext) {
        const evaluate = page.evaluate.bind(page)
        let first = true
        page.evaluate = async (...args) => {
          if (first) {
            first = false
            await page.goto('https://passport.suning.com/ids/login')
            throw Error('Execution context was destroyed, most likely because of a navigation.')
          }
          return evaluate(...args)
        }
      }
      try { return await task(page) }
      finally { signal.removeEventListener('abort', cancel); await page.close().catch(() => undefined) }
    },
  }
}
const input = { action: 'comments', sources: ['suning'], kind: 'product', target: productUrl, limit: 5 }
const options = (html, extra = {}) => ({ browser: adapterRuntime(html, extra), signal: new AbortController().signal, target: productUrl, ref: () => 'test-ref', settleMs: 0, ...extra })

test('adapter uses AI-selected observed review control and returns validated partial evidence', async () => {
  let decisions = 0
  const result = await researchSuning(input, options(productHtml, { decide: async (observation) => {
    decisions++
    assert.equal(observation.step, 0)
    assert.equal(observation.candidates.length, 1)
    assert.equal(observation.candidates[0].action, 'open_reviews')
    assert.doesNotMatch(JSON.stringify(observation), /加入购物车|PRIVATE_COOKIE/)
    return { action: 'click', candidateId: observation.candidates[0].id }
  } }))
  assert.equal(decisions, 1)
  assert.equal(result.items.length, 2)
  assert.equal(result.completeness, 'partial')
  assert.equal(result.items[0].parentId, '0000000000/11949597130')
  assert.equal(result.loadedCount, 2)
  const actualTabStructure = productHtml.replace('id="pro_detail_tab"', 'id="different-tab-container"').replace('<a href="javascript:void(0)"', '<span id="productCommTitle"><a href="javascript:void(0)"').replace('评价（2）</a>', '评价（2）</a></span>')
  const current = await researchSuning(input, options(actualTabStructure))
  assert.equal(current.items.length, 2, 'the live productCommTitle tab does not require the old tab container id')
  const lazyTab = productHtml.replace('id="pro_detail_tab"', 'id="lazy-tab"') + '<script>setTimeout(()=>document.getElementById("lazy-tab").id="pro_detail_tab",150)</script>'
  const lazyResult = await researchSuning(input, options(lazyTab, { settleMs: 500 }))
  assert.equal(lazyResult.items.length, 2, 'wait for the review control before deciding no usable entry exists')
})

test('model cannot invent selectors/actions or click purchase controls with deceptive review labels', async () => {
  await assert.rejects(researchSuning(input, options(productHtml, { decide: async () => ({ action: 'click', candidateId: '999999' }) })), { code: 'UPSTREAM_BROKEN' })
  const deceptive = productHtml.replace('href="javascript:void(0)"', 'href="javascript:purchase()"')
  let called = false
  await assert.rejects(researchSuning(input, options(deceptive, { decide: async () => { called = true; return { action: 'finish' } } })), { code: 'UPSTREAM_BROKEN' })
  assert.equal(called, false)
})

test('live cluster layout separates buyer text, dates, replies, total and global rating', async () => {
  const result = await researchSuning(input, options(clusterHtml))
  assert.equal(result.items.length, 2)
  assert.equal(result.reportedTotal, '1015')
  assert.equal(result.items[0].author, '测试用户甲')
  assert.equal(result.items[0].publishedAt, '2021-02-23 10:17:30')
  assert.equal(result.items[0].rating, undefined)
  assert.equal(result.items[0].text, '合成评价：日产冰量满足测试门店需求。')
  assert.doesNotMatch(result.items[0].text, /商家回复|提交|2021|有用/)
  assert.equal(result.items[1].publishedAt, '2021-02-22 12:46:57')
})

test('HTTP errors and uncorroborated zero-review placeholders never become empty success', async () => {
  const empty = '<h1 id="itemDisplayName">测试商品</h1><div id="product-review"><span class="rv-total">0</span><div class="rv-empty">暂无评价</div></div>'
  await assert.rejects(researchSuning(input, options(empty)), { code: 'UPSTREAM_BROKEN' })
  const fetched = empty + '<script>fetch("https://review.suning.com/ajax/review").catch(()=>{})</script>'
  await assert.rejects(researchSuning(input, options(fetched, { reviewStatus: 403, settleMs: 300 })), { code: 'UPSTREAM_BROKEN' })
  const result = await researchSuning(input, options(fetched, { reviewStatus: 200, settleMs: 300 }))
  assert.equal(result.items.length, 0)
  await assert.rejects(researchSuning(input, options(productHtml, { httpStatus: 429 })), { code: 'RATE_LIMITED' })
})

test('delayed redirects are checked before publishing initial product data, and cancellation stops waiting', async () => {
  const html = productHtml + '<script>setTimeout(()=>location.href="https://passport.suning.com/ids/login",100)</script>'
  await assert.rejects(researchSuning({ ...input, action: 'read' }, options(html, { settleMs: 1000 })), { code: 'NEED_LOGIN' })
  const controller = new AbortController()
  const promise = researchSuning({ ...input, action: 'read' }, options('<h1>加载中</h1>', { signal: controller.signal, settleMs: 5000 }))
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(promise, { code: 'CANCELLED' })
  await assert.rejects(researchSuning({ ...input, action: 'read' }, options(productHtml, { destroyContext: true })), { code: 'NEED_LOGIN' })
})

test('persistent runtime preserves local session across restart, closes task pages on abort, and retains a challenge for manual recovery', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-suning-runtime-'))
  const runtime = createResearchPlaywright(directory, { headless: true })
  const controller = new AbortController()
  try {
    assert.equal(runtime.connected(), false)
    await runtime.withPage(controller.signal, async (page) => {
      await page.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: productHtml }))
      await page.goto(productUrl)
      await page.context().addCookies([
        { name: 'synthetic_session', value: 'PRIVATE_COOKIE', domain: '.suning.com', path: '/', expires: Math.floor(Date.now() / 1000) + 3600, secure: true },
        { name: 'session_only', value: 'PRIVATE_SESSION', domain: '.suning.com', path: '/', secure: true },
      ])
    })
    await runtime.disconnect()
    await runtime.withPage(controller.signal, async (page) => {
      assert.equal((await page.context().cookies(productUrl)).find((cookie) => cookie.name === 'synthetic_session')?.value, 'PRIVATE_COOKIE')
      assert.equal((await page.context().cookies(productUrl)).find((cookie) => cookie.name === 'session_only')?.value, 'PRIVATE_SESSION')
      assert.ok(page.context().pages().length <= 2, 'session restoration must not accumulate duplicate home tabs')
    })
    let taskPage
    await assert.rejects(runtime.withPage(controller.signal, async (page) => {
      taskPage = page
      await page.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>用户登录</title>' }))
      await page.goto('https://passport.suning.com/ids/login')
      throw new ResearchError('NEED_LOGIN', '需要登录')
    }), { code: 'NEED_LOGIN' })
    assert.equal(taskPage.isClosed(), false)
    await runtime.openLogin()
    assert.equal(taskPage.url(), 'https://passport.suning.com/ids/login')
    const aborted = new AbortController()
    await assert.rejects(runtime.withPage(aborted.signal, async (page) => {
      aborted.abort()
      await page.waitForTimeout(1000)
    }))
    assert.equal(taskPage.isClosed(), false, 'another task cancellation preserves the manual login page')
  } finally {
    await runtime.dispose()
    assert.equal(runtime.connected(), false)
    assert.equal(dirname(directory), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('cancellation during browser startup returns promptly and disposal closes a late launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-suning-launch-'))
  const started = Promise.withResolvers()
  const pendingLaunch = Promise.withResolvers()
  let closed = false
  const context = { pages: () => [], setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, once() {}, async close() { closed = true } }
  const runtime = createResearchPlaywright(directory, { executable: () => 'synthetic-chrome', launch: async () => {
    started.resolve()
    return pendingLaunch.promise
  } })
  try {
    const controller = new AbortController()
    const pending = runtime.withPage(controller.signal, async () => { assert.fail('cancelled task must not start') })
    await started.promise
    controller.abort()
    await assert.rejects(pending, { code: 'CANCELLED' })
    const dispose = runtime.dispose()
    pendingLaunch.resolve(context)
    await dispose
    assert.equal(closed, true)
  } finally {
    await runtime.dispose()
    assert.equal(dirname(directory), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true })
  }
})
