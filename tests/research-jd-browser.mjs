import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { collectJdPage } from '../desktop-dist/research-jd.mjs'

// Every request is fulfilled locally. This suite never visits JD, uses a
// person's profile, or needs an account; the HTML is explicitly synthetic.
const candidates = [
  process.env.SHOP_RESEARCH_BROWSER_PATH,
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ...(process.platform === 'linux' ? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'] : []),
  ...(process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : []),
]
const executablePath = candidates.find((path) => path && existsSync(path))
assert.ok(executablePath, 'Install Chrome or set SHOP_RESEARCH_BROWSER_PATH to run offline DOM validation')
const searchHtml = await readFile(new URL('./fixtures/research-jd-search.html', import.meta.url), 'utf8')
const productHtml = await readFile(new URL('./fixtures/research-jd-product.html', import.meta.url), 'utf8')
const modernProductHtml = await readFile(new URL('./fixtures/research-jd-modern-product.html', import.meta.url), 'utf8')
const modernSearchHtml = await readFile(new URL('./fixtures/research-jd-modern-search.html', import.meta.url), 'utf8')
const reviewResource = (status) => ({ name: 'https://api.m.jd.com/?functionId=getLegoWareDetailComment&token=PRIVATE_RESOURCE_TOKEN', responseStatus: status })
const browser = await chromium.launch({ executablePath, headless: true })
const context = await browser.newContext({ serviceWorkers: 'block' })
let body = ''
await context.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }))
const page = await context.newPage()
let cases = 0
async function collect(html, action = 'read', { url = 'https://item.jd.com/100123.html', id = '100123', limit = 5, resources = [], waitMs = 0 } = {}) {
  body = html
  await page.goto(url)
  await page.evaluate(() => { document.cookie = 'test_secret=PRIVATE_COOKIE' })
  await page.evaluate((resources) => {
    const original = performance.getEntriesByType.bind(performance)
    Object.defineProperty(performance, 'getEntriesByType', { configurable: true, value: (type) => type === 'resource' ? [...original(type), ...resources] : original(type) })
  }, resources)
  const result = await page.evaluate('(' + collectJdPage.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(id) + ',' + limit + ',' + waitMs + ')')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COOKIE|PRIVATE_RESOURCE_TOKEN/)
  cases++
  return result
}
try {
  const search = await collect(searchHtml, 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(search.gate, 'ok', 'a normal login header is not a login wall')
  assert.equal(search.products.length, 3, 'old/new cards deduplicate by SKU and ignore malformed IDs')
  assert.equal(search.products[0].id, '100123')
  assert.equal(search.products[0].priceText, '¥899.00')
  assert.equal(search.products[0].priceConditions, '会员券后价，运费另计')
  assert.equal(search.products[1].priceText, '¥1,299 起')
  assert.equal(search.products[2].priceText, undefined, 'a product without price is still a real product')
  assert.equal(search.products[2].shop, undefined)
  const limited = await collect(searchHtml, 'search', { url: 'https://search.jd.com/Search?keyword=test', limit: 1 })
  assert.equal(limited.products.length, 1)
  const emptySearch = await collect('<title>京东搜索</title><div class="search-empty">没有找到相关商品</div>', 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(emptySearch.emptyConfirmed, true)
  assert.equal(emptySearch.loaded, true)
  const brokenSearch = await collect('<title>京东搜索</title><div data-sku="100123">页面结构变化，缺少标题</div>', 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(brokenSearch.loaded, false)
  assert.equal(brokenSearch.emptyConfirmed, false)
  const modernSearch = await collect(modernSearchHtml, 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(modernSearch.products[0].shop, '测试商用制冰机旗舰店')
  assert.equal(modernSearch.products[0].url, 'https://item.jd.com/100123.html')
  assert.match(modernSearch.products[0].priceConditions, /新人价/)
  assert.match(modernSearch.products[0].priceConditions, /满500减150/)
  assert.doesNotMatch(modernSearch.products[0].priceText, /825/)
  const mismatchedLink = await collect(modernSearchHtml.replace('item.jd.com/100123.html', 'item.jd.com/999.html'), 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(mismatchedLink.loaded, false)
  const missingTitle = await collect('<div data-sku="100123"><span class="_name_x_1"><span class="_limit_x_2">测试旗舰店</span></span></div>', 'search', { url: 'https://search.jd.com/Search?keyword=test' })
  assert.equal(missingTitle.loaded, false, 'a shop name cannot substitute for a product title')

  const detail = await collect(productHtml)
  assert.equal(detail.loaded, true)
  assert.equal(detail.products[0].title, '商用制冰机 40kg/天')
  assert.equal(detail.products[0].shop, '测试设备店')
  assert.equal(detail.products[0].specs['容量'], '40kg/天')
  assert.equal(detail.products[0].specs['电压'], '220V')
  assert.equal(detail.products[0].priceConditions, '会员券后价，配送地区未选择')
  assert.equal(await page.evaluate(() => window.purchaseClicked), undefined)
  const missing = await collect('<title>京东</title><h1 class="sku-name">未展示价格和店铺的商品</h1>')
  assert.equal(missing.products[0].shop, undefined)
  assert.equal(missing.products[0].priceText, undefined)
  const skeleton = await collect('<title>京东</title><div id="spec-list" style="height:20px">加载中</div>')
  assert.equal(skeleton.loaded, false, 'a visible skeleton and generic page title are not a product')
  const unrelatedPrice = await collect(productHtml.replace('<div class="price jd-price">¥899.00</div>', '<aside><div class="p-price">¥9.90 推荐商品</div></aside>'))
  assert.equal(unrelatedPrice.products[0].priceText, undefined, 'a recommendation price must not become the target product price')
  const modernDetail = await collect(modernProductHtml)
  assert.equal(modernDetail.products[0].title, '测试商用制冰机 45kg/天', 'the favorite control is not part of the title')
  assert.equal(modernDetail.products[0].priceText, '¥1140.27', 'the crossed-out price is not the selected price')
  assert.equal(modernDetail.products[0].priceConditions, '首单到手价')
  assert.equal(modernDetail.products[0].specs['款式'], '45kg/天')

  const comments = await collect(productHtml, 'comments')
  assert.equal(comments.loaded, true)
  assert.equal(comments.comments.length, 2)
  assert.equal(comments.reportedTotal, '10万+')
  assert.equal(comments.comments[0].date, '2026-11-18 10:20:00')
  assert.equal(comments.comments[0].rating, '4/5')
  assert.equal(comments.comments[1].date, undefined)
  assert.equal(comments.comments[1].rating, undefined)
  assert.equal(await page.evaluate(() => window.reviewTabOpened), true)
  assert.equal(await page.evaluate(() => window.purchaseClicked), undefined)
  const long = await collect(productHtml.replace('产冰量符合描述，工作时有一些噪音。', '长'.repeat(2100)), 'comments', { limit: 1 })
  assert.equal(long.comments[0].text.length, 2000)
  assert.equal(long.comments[0].truncated, true)
  const emptyComments = await collect('<h1 class="sku-name">商品</h1><section id="comment">暂无商品评价</section>', 'comments')
  assert.equal(emptyComments.emptyConfirmed, true)
  assert.equal(emptyComments.loaded, true)
  const brokenComments = await collect('<h1 class="sku-name">商品</h1><section id="comment">评价尚未加载</section>', 'comments')
  assert.equal(brokenComments.loaded, false)
  assert.equal(brokenComments.emptyConfirmed, false)
  const unrelatedComments = await collect('<h1 class="sku-name">商品</h1><aside class="comment-item"><p class="comment-con">其他位置的文字</p></aside>', 'comments')
  assert.equal(unrelatedComments.loaded, false, 'a missing review area must not be replaced by unrelated text')
  const modernComments = await collect(modernProductHtml, 'comments', { resources: [reviewResource(200)] })
  assert.equal(modernComments.loaded, true)
  assert.equal(modernComments.comments.length, 2)
  assert.equal(modernComments.reportedTotal, '5000+')
  assert.equal(modernComments.comments[0].author, '用***甲')
  assert.equal(modernComments.comments[0].text, '出冰速度符合预期，包装完好。')
  assert.equal(modernComments.comments[0].rating, undefined, 'a global 99% positive rate is not an individual rating')
  assert.equal(modernComments.comments[1].date, '2026-11-18')
  assert.doesNotMatch(modernComments.comments[1].text, /用\*\*\*乙|45kg|2026/)
  const modernEmptyHtml = '<h1 class="sku-title">测试商品</h1><div class="product-price-panel--options-comment-count">0</div><div id="comment-root"><div id="comment-title">买家评价</div><div class="item-empty">暂无评价，快来抢首评吧。</div></div>'
  const forbiddenEmpty = await collect(modernEmptyHtml, 'comments', { resources: [reviewResource(403)] })
  assert.equal(forbiddenEmpty.loaded, false)
  assert.equal(forbiddenEmpty.emptyConfirmed, false)
  assert.equal(forbiddenEmpty.reviewHttpStatus, 403)
  const unknownEmpty = await collect(modernEmptyHtml, 'comments')
  assert.equal(unknownEmpty.loaded, false, 'an unverified modern empty placeholder is not evidence of zero reviews')
  assert.equal(unknownEmpty.emptyConfirmed, false)
  const realEmpty = await collect(modernEmptyHtml, 'comments', { resources: [reviewResource(200)] })
  assert.equal(realEmpty.loaded, true)
  assert.equal(realEmpty.emptyConfirmed, true)
  assert.equal(realEmpty.reportedTotal, '0')
  const conflictingEmpty = await collect(modernEmptyHtml.replace('>0</div>', '>5000+</div>'), 'comments', { resources: [reviewResource(200)] })
  assert.equal(conflictingEmpty.emptyConfirmed, false, 'a positive total and an empty placeholder conflict')
  const staleRows = await collect(modernProductHtml, 'comments', { resources: [reviewResource(200), reviewResource(403)] })
  assert.equal(staleRows.loaded, false)
  assert.equal(staleRows.comments.length, 0, 'a failed new request cannot publish stale rows as fresh evidence')
  const recoveredRows = await collect(modernProductHtml, 'comments', { resources: [reviewResource(403), reviewResource(200)] })
  assert.equal(recoveredRows.loaded, true)
  const onlyAuthor = await collect('<h1 class="sku-title">测试商品</h1><div id="comment-root"><ul class="list"><li><div class="comment-user">用***甲</div><button>举报</button></li></ul></div>', 'comments')
  assert.equal(onlyAuthor.loaded, false)
  const lazyReviews = modernEmptyHtml + '<script>setTimeout(()=>{document.querySelector("#comment-root").innerHTML = \'<ul class="list"><li><div class="comment-user">用***甲</div><p>真正加载后的评价</p></li></ul>\';},200);</script>'
  const lazy = await collect(lazyReviews, 'comments', { resources: [reviewResource(200)], waitMs: 1200 })
  assert.equal(lazy.comments[0].text, '真正加载后的评价', 'wait for rendering before accepting a zero placeholder')

  const gates = [
    ['<title>京东-欢迎登录</title>', 'https://passport.jd.com/new/login.aspx', 'login'],
    ['<title>京东安全验证</title>', 'https://item.jd.com/100123.html', 'verification'],
    ['<title>京东</title>', 'https://search.jd.com/risk_handler', 'verification'],
    ['<title>访问过于频繁</title>', 'https://item.jd.com/100123.html', 'rate_limited'],
    ['<title>京东</title><p>商品已下架</p>', 'https://item.jd.com/100123.html', 'not_found'],
    ['<title>京东</title><p>该商品链接失效或不存在，请前往首页选购</p>', 'https://item.jd.com/100123.html', 'not_found'],
    ['<title>京东</title><h1 class="sku-title" hidden>旧标题</h1><p>该商品链接失效或不存在</p>', 'https://item.jd.com/100123.html', 'not_found'],
    ['<title>PC频控页 -京东商城</title><p>该商品链接失效或不存在</p>', 'https://item.jd.com/100123.html', 'rate_limited'],
    [productHtml, 'https://item.jd.com/999.html', 'unexpected'],
  ]
  for (const [html, url, gate] of gates) assert.equal((await collect(html, 'read', { url })).gate, gate)
  const normal = await collect(productHtml.replace('商用制冰机 40kg/天</h1>', '带安全验证提示说明的设备</h1>'))
  assert.equal(normal.gate, 'ok', 'ordinary product descriptions are not security gates')
  const hiddenChallenge = await collect(productHtml + '<div id="captcha" hidden>验证</div>')
  assert.equal(hiddenChallenge.gate, 'ok')
  const visibleChallenge = await collect(productHtml + '<div id="captcha">完成安全验证</div>')
  assert.equal(visibleChallenge.gate, 'verification')
  console.log('PASS ' + cases + ' offline Chromium DOM cases: product identity, prices, specs, review scope, empty states, gates, and read-only controls')
} finally {
  await browser.close()
}
