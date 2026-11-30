import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ResearchInput, ResearchItem, ResearchSourceResult } from './research-contract.js'
import { ResearchError, type CliRun } from './research-runtime.mjs'

export function jdProductUrl(target: string): string {
  let url: URL
  try { url = new URL(target) } catch { throw new ResearchError('BAD_INPUT', '请使用搜索返回的商品引用，或完整京东商品链接。') }
  if (url.protocol !== 'https:' || url.hostname !== 'item.jd.com' || url.port || url.username || url.password || !/^\/\d{1,20}\.html$/.test(url.pathname)) {
    throw new ResearchError('BAD_INPUT', '京东商品链接应为 https://item.jd.com/商品编号.html，请重新搜索或检查链接。')
  }
  return 'https://item.jd.com' + url.pathname
}

const productRowSchema = z.object({
  id: z.string().regex(/^\d{1,20}$/), title: z.string().min(1).max(500), shop: z.string().max(200).optional(),
  url: z.string().max(4096).optional(),
  priceText: z.string().max(300).optional(), priceConditions: z.string().max(500).optional(),
  specs: z.record(z.string().max(80), z.string().max(500)).optional(),
})
const commentRowSchema = z.object({
  text: z.string().min(1).max(2000), author: z.string().max(100).optional(),
  date: z.string().max(100).optional(), rating: z.string().max(100).optional(),
  specs: z.record(z.string().max(80), z.string().max(500)).optional(), truncated: z.boolean(),
})
const snapshotSchema = z.object({
  gate: z.enum(['ok', 'login', 'verification', 'rate_limited', 'not_found', 'unexpected']),
  loaded: z.boolean(), emptyConfirmed: z.boolean(),
  products: z.array(productRowSchema).max(30), comments: z.array(commentRowSchema).max(20),
  reportedTotal: z.string().max(100).optional(),
  reviewHttpStatus: z.number().int().min(100).max(599).optional(),
})

/**
 * Runs only in our task's OpenCLI browser page. No account data or raw HTML is
 * returned. Selectors build on OpenCLI's Apache-2.0 JD adapters; this text-only
 * path avoids their image dependency, default shop, and silent empty results.
 */
export async function collectJdPage(action: 'search' | 'read' | 'comments', expectedId: string, limit: number, waitMs = 12_000) {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const normalize = (value: string | null | undefined, max = 500) => (value || '').replace(/\s+/g, ' ').trim().slice(0, max)
  const visible = (el: Element) => {
    const style = getComputedStyle(el)
    return !el.closest('[hidden], [aria-hidden="true"]') && style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0
  }
  const text = (el: Element | null, max = 500) => el ? normalize((el as HTMLElement).innerText ?? el.textContent, max) : ''
  const firstText = (selector: string, root: ParentNode = document, max = 500) => {
    for (const candidate of selector.split(',')) {
      for (const el of root.querySelectorAll(candidate.trim())) if (visible(el) && text(el, max)) return text(el, max)
    }
    return ''
  }
  const productMarker = () => [...document.querySelectorAll('.sku-name, .sku-title, .product-title, #name h1, #J-detail, #spec-list, #SPXQ-title')].find(visible)
  function gate(): 'ok' | 'login' | 'verification' | 'rate_limited' | 'not_found' | 'unexpected' {
    const url = new URL(location.href)
    const title = document.title
    const challenge = [...document.querySelectorAll('#JDJRV-wrap, .JDJRV-wrap, #captcha, [class*="captcha-container"], [class*="verify-wrap"]')].some(visible)
    if (/PC频控页|频控页|请求过于频繁|访问过于频繁|请求太频繁/.test(title)) return 'rate_limited'
    if (/risk_handler|\/(?:captcha|verify|validate)(?:\/|$)/i.test(url.pathname) || url.searchParams.has('risk_handler') ||
      /安全验证|安全校验|京东验证|访问受限|security verification/i.test(title) || challenge) return 'verification'
    if (url.hostname === 'passport.jd.com' || /\/login\.aspx$/.test(url.pathname) || /京东.*(?:欢迎登录|登录页)/.test(title)) return 'login'
    if (!productMarker() && /该商品链接失效或不存在|商品链接(?:已)?失效|商品已下架|商品不存在|您访问的页面不存在/.test(document.body?.innerText || '')) return 'not_found'
    if (action === 'search') return url.hostname === 'search.jd.com' && /^\/Search\/?$/i.test(url.pathname) ? 'ok' : 'unexpected'
    return url.hostname === 'item.jd.com' && url.pathname === '/' + expectedId + '.html' ? 'ok' : 'unexpected'
  }
  const blank = (state = gate()) => ({ gate: state, loaded: false, emptyConfirmed: false, products: [] as z.infer<typeof productRowSchema>[], comments: [] as z.infer<typeof commentRowSchema>[], reportedTotal: undefined as string | undefined, reviewHttpStatus: undefined as number | undefined })
  function price(root: ParentNode, detail = false) {
    const selectors = detail
      ? '.product-price-panel .product-price--main, .J-p-' + expectedId + ', #summary-price .p-price, .summary-price .p-price, .price.jd-price, .product-price [class*="num"], .product-info [class*="price-current"], .product-info [class*="price_current"]'
      : '.p-price, .price.jd-price, [class*="price-current"], [class*="price_current"], [class*="_price_"], [class*="price"] [class*="num"], [class*="Price"] [class*="price"], .price'
    const priceText = firstText(selectors, root, 300)
    const conditionSelectors = '.product-price-panel .product-price--activity-item--tag, .p-promotions, .summary-price .summary-info, [class*="price-desc"], [class*="priceDesc"], [class*="price-label"], [class*="priceLabel"], [class*="_subsidy_"], [class*="_textTag_"]'
    const priceConditions = [...new Set([...root.querySelectorAll(conditionSelectors)].filter(visible).map((el) => text(el, 200)).filter(Boolean))].slice(0, 5).join('；').slice(0, 500)
    return { priceText: priceText || undefined, priceConditions: priceConditions || undefined }
  }
  function searchProducts() {
    const rows: z.infer<typeof productRowSchema>[] = []
    const seen = new Set<string>()
    for (const card of document.querySelectorAll('li.gl-item[data-sku], div[data-sku]')) {
      if (!visible(card)) continue
      const id = card.getAttribute('data-sku') || ''
      if (!/^\d{1,20}$/.test(id) || seen.has(id)) continue
      let url: string | undefined
      for (const anchor of card.querySelectorAll('a[href]')) {
        try {
          const href = new URL(anchor.getAttribute('href')!, location.href)
          const match = href.pathname.match(/^\/(\d{1,20})\.html$/)
          if (href.protocol === 'https:' && href.hostname === 'item.jd.com' && !href.port && !href.username && !href.password && match) {
            url = 'https://item.jd.com' + href.pathname
            if (match[1] !== id) url = 'mismatched-sku'
            break
          }
        } catch { /* Not a product link. */ }
      }
      if (url === 'mismatched-sku') continue
      const title = firstText('.p-name em, .p-name a, [class*="title"], [class*="goods-name"], [class*="goodsName"], [class*="product-name"]', card) ||
        normalize(card.querySelector('a[title]')?.getAttribute('title')) || normalize(card.querySelector('img[alt]')?.getAttribute('alt'))
      if (!title) continue
      seen.add(id)
      rows.push({ id, title, url, shop: firstText('.p-shop, [class*="shop"], [class*="_name_"] > [class*="_limit_"]', card, 200) || undefined, ...price(card) })
      if (rows.length >= limit) break
    }
    return rows
  }
  function readProduct() {
    const specs: Record<string, string> = Object.create(null)
    const setSpec = (key: string, value: string) => {
      key = normalize(key, 80).replace(/[：:]+$/, '')
      value = normalize(value, 500)
      if (key && value && !['__proto__', 'prototype', 'constructor'].includes(key) && Object.keys(specs).length < 40) specs[key] = value
    }
    for (const el of document.querySelectorAll('#parameter2 li, .parameter2 li, .Ptable-item, .attrs li, [class*="parameter"] li')) {
      const line = text(el)
      const match = line.match(/^([^：:]{1,80})[：:]\s*(.+)$/)
      if (match) setSpec(match[1], match[2])
      else if (el.querySelector('dt') && el.querySelector('dd')) setSpec(text(el.querySelector('dt')), text(el.querySelector('dd')))
    }
    for (const group of document.querySelectorAll('#choose-attrs .li, .specification-series-layout, .specification-group')) {
      const label = firstText('.dt, .layout-label, .specification-label, .specification-group-label, .label', group, 80)
      const value = firstText('.item.selected, .specification-item-sku--selected, .specification-series-item--selected, [aria-selected="true"]', group)
      if (label && value) setSpec(label, value)
    }
    const candidateTitle = firstText('.sku-title-text, .sku-name, .sku-title, .product-title, #name h1') ||
      normalize(document.title.replace(/【价格.*$|【行情.*$|【图片.*$|[-_]\s*京东.*$/g, ''))
    const title = /^(?:京东|京东商城|京东商品|商品详情|加载中[.。…]*)$/.test(candidateTitle) ? '' : candidateTitle
    return {
      id: expectedId, title, ...price(document, true),
      shop: firstText('.J-shop-name, .shopName, .shop-name, .top-name, [class*="shop"] [class*="name"]', document, 200) || undefined,
      specs,
    }
  }
  function reviewRequestStatus() {
    for (const entry of performance.getEntriesByType('resource').reverse()) {
      try {
        const url = new URL(entry.name)
        if (url.hostname !== 'api.m.jd.com' || url.searchParams.get('functionId') !== 'getLegoWareDetailComment') continue
        const status = (entry as PerformanceResourceTiming).responseStatus
        return status >= 100 && status <= 599 ? status : undefined
      } catch { /* Resource timing is only supporting evidence, not a new API request. */ }
    }
    return undefined
  }
  function readComments() {
    const root = document.querySelector('#comment-root, .comment-root, #comment, #comment-list, [class*="comment-list"], [class*="commentList"], [class*="review-list"]')
    const rows: z.infer<typeof commentRowSchema>[] = []
    const seen = new Set<string>()
    const modern = root?.matches('#comment-root, .comment-root') ?? false
    const rowSelectors = '.comment-item, [class*="comment-item"], [class*="commentItem"], [class*="review-item"]' + (modern ? ', ul.list > li' : '')
    for (const el of (root || document.createDocumentFragment()).querySelectorAll(rowSelectors)) {
      if (!visible(el)) continue
      let fullText = firstText('.comment-con, .comment-content, [class*="commentContent"], [class*="review-content"]', el, 20_000)
      // New preview cards have a .comment-user but may leave the review text
      // unlabelled. Restrict fallback to that known list, excluding metadata
      // and controls; never fall back to arbitrary page/body text.
      if (!fullText && modern && el.matches('ul.list > li') && el.querySelector('.comment-user')) {
        const fragments: string[] = []
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let node: Node | null
        let length = 0
        while ((node = walker.nextNode()) && length < 20_000) {
          const parent = node.parentElement
          if (!parent || !visible(parent) || parent.closest('.comment-user, .order-info, .comment-time, .review-date, [class*="commentDate"], [class*="comment-star"], [aria-label*="星"], [data-score], button, a, [role="button"], script, style')) continue
          const fragment = normalize(node.textContent, 20_000)
          if (fragment) { fragments.push(fragment); length += fragment.length }
        }
        fullText = normalize(fragments.join(' '), 20_000)
      }
      if (!fullText) continue
      const author = firstText('.comment-user, .user-info, .user-name, [class*="userName"]', el, 100)
      const order = firstText('.order-info, [class*="order-info"], [class*="orderInfo"]', el, 600)
      const date = firstText('.comment-time, .review-date, [class*="commentDate"]', el, 100) || (order.match(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}(?:日)?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?/)?.[0] ?? '')
      const ratingEl = el.querySelector('[class*="comment-star"], [aria-label*="星"], [data-score]')
      const starClass = typeof ratingEl?.className === 'string' ? ratingEl.className.match(/(?:^|\s)star([1-5])(?:\s|$)/)?.[1] : undefined
      const rating = ratingEl?.getAttribute('aria-label') || (starClass ? starClass + '/5' : '')
      const key = author + '|' + fullText + '|' + date
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ text: fullText.slice(0, 2000), author: author || undefined, date: date || undefined, rating: rating || undefined, truncated: fullText.length > 2000,
        specs: order ? { '页面规格与时间': order.slice(0, 500) } : undefined })
      if (rows.length >= limit) break
    }
    const reportedTotal = firstText('.comment-count, #comment-count, [class*="commentCount"]', root || document.createDocumentFragment(), 100) ||
      text(root).match(/(?:商品评价|买家评价)\s*[（(]\s*([\d.万亿+]+)\s*[)）]/)?.[1] ||
      firstText('.product-price-panel--options-comment-count', document, 100)
    const reviewHttpStatus = reviewRequestStatus()
    // On the live modern page a failed HTTP 403 renders the same empty message
    // as a genuine zero count. A modern empty state therefore needs a
    // successful review response AND an explicit zero total.
    const explicitEmpty = !!root && visible(root) && /暂无(?:商品)?评价|还没有(?:人)?评价|暂时没有评价/.test((root as HTMLElement).innerText || '')
    const emptyConfirmed = explicitEmpty && (!modern || (reviewHttpStatus !== undefined && reviewHttpStatus >= 200 && reviewHttpStatus < 300 && reportedTotal === '0'))
    return { rows, reportedTotal: reportedTotal || undefined, emptyConfirmed, reviewHttpStatus }
  }
  const deadline = Date.now() + waitMs
  while (true) {
    const state = gate()
    if (state !== 'ok') return blank(state)
    if (action === 'search' ? searchProducts().length > 0 || document.querySelector('.notice-filter-noresult, .search-empty, [class*="no-result"]') : productMarker()) break
    if (Date.now() >= deadline) return blank()
    await sleep(400)
  }
  if (action === 'search') {
    let products = searchProducts()
    for (let i = 0; i < 2 && products.length > 0 && products.length < limit && waitMs > 0; i++) {
      window.scrollBy(0, Math.max(innerHeight, 700))
      await sleep(800)
      if (gate() !== 'ok') return blank()
      products = searchProducts()
    }
    const emptyEl = document.querySelector('.notice-filter-noresult, .search-empty, [class*="no-result"]')
    const emptyConfirmed = !!emptyEl && visible(emptyEl) && /没有找到|暂无|无相关|没有相关/.test(text(emptyEl))
    return { ...blank(), loaded: products.length > 0 || emptyConfirmed, emptyConfirmed, products }
  }
  if (action === 'read') {
    let product = readProduct()
    const detailDeadline = Math.min(deadline, Date.now() + 2500)
    while (waitMs > 0 && (!product.priceText || !product.shop) && Date.now() < detailDeadline) {
      await sleep(300)
      if (gate() !== 'ok') return blank()
      product = readProduct()
    }
    return { ...blank(), loaded: !!product.title && !!productMarker(), products: product.title ? [product] : [] }
  }
  // Open only the review tab. These exact labels cannot activate purchase or
  // submit-review controls; no product/SKU selection or cart actions are used.
  for (const tab of document.querySelectorAll('#detail .tab-main li, .detail .tab-main li, [role="tab"], a[href="#comment"]')) {
    if (visible(tab) && /^(?:商品评价|买家评价)(?:\s*[（(][\d.万亿+]+[)）])?$/.test(text(tab, 100))) {
      (tab as HTMLElement).click()
      break
    }
  }
  document.querySelector('#comment-root, .comment-root, #comment, #comment-list, [class*="comment-list"], [class*="review-list"]')?.scrollIntoView({ block: 'start' })
  const commentDeadline = Date.now() + Math.min(waitMs, 6000)
  let emptyObservedAt: number | undefined
  while (true) {
    const state = gate()
    if (state !== 'ok') return blank(state)
    const comments = readComments()
    const failedRequest = comments.reviewHttpStatus !== undefined && comments.reviewHttpStatus >= 400
    if (comments.emptyConfirmed) emptyObservedAt ??= Date.now()
    else emptyObservedAt = undefined
    const stableEmpty = comments.emptyConfirmed && (waitMs === 0 || (emptyObservedAt !== undefined && Date.now() - emptyObservedAt >= 600))
    if (failedRequest || comments.rows.length || stableEmpty || Date.now() >= commentDeadline) {
      return { ...blank(), loaded: !failedRequest && (comments.rows.length > 0 || stableEmpty), emptyConfirmed: !failedRequest && stableEmpty,
        comments: failedRequest ? [] : comments.rows, reportedTotal: comments.reportedTotal, reviewHttpStatus: comments.reviewHttpStatus }
    }
    await sleep(400)
  }
}

export async function researchJd(input: ResearchInput, options: {
  run: CliRun; profileId: string; signal: AbortSignal; target?: string; ref: (url: string) => string
}): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
  if (!['search', 'read', 'comments'].includes(input.action)) throw new ResearchError('BAD_INPUT', '京东调研动作无效。')
  const action = input.action as 'search' | 'read' | 'comments'
  const requestedLimit = action === 'search' ? input.limit ?? 5 : input.limit ?? 20
  const limit = Math.min(requestedLimit, action === 'search' ? 30 : 20)
  const url = action === 'search' ? 'https://search.jd.com/Search?keyword=' + encodeURIComponent(input.query!) + '&enc=utf-8' : jdProductUrl(options.target!)
  const id = action === 'search' ? '' : new URL(url).pathname.slice(1, -5)
  const session = 'shop-research-jd-' + randomUUID()
  const scope = ['browser', '--session', session, '--window', 'background']
  const timeout = AbortSignal.timeout(45_000)
  const signal = AbortSignal.any([options.signal, timeout])
  let attempted = false
  try {
    attempted = true
    await options.run([...scope, 'open', url], { profileId: options.profileId, source: 'jd', signal, timeout: 25_000 })
    const script = '(' + collectJdPage.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(id) + ',' + limit + ')'
    const parsed = snapshotSchema.safeParse(await options.run([...scope, 'eval', script], { profileId: options.profileId, source: 'jd', signal, timeout: 30_000 }))
    signal.throwIfAborted()
    if (!parsed.success) throw new ResearchError('UPSTREAM_BROKEN', '京东页面返回格式异常，未取得可核验资料。')
    const data = parsed.data
    if (data.gate === 'login') throw new ResearchError('NEED_LOGIN', '京东需要登录。', '请在调研渠道中打开京东，由本人登录后重试。')
    if (data.gate === 'verification') throw new ResearchError('PLATFORM_BLOCKED', '京东要求安全验证。', '请在调研渠道中打开京东，由本人完成验证后重试。')
    if (data.gate === 'rate_limited') throw new ResearchError('RATE_LIMITED', '京东请求受到限流，已暂停该渠道，请稍后再试。')
    if (data.gate === 'not_found') throw new ResearchError('NOT_FOUND', '京东当前显示商品链接失效或页面不存在，请重新搜索并核对来源。')
    if (action === 'comments' && data.reviewHttpStatus !== undefined && data.reviewHttpStatus >= 400) {
      if (data.reviewHttpStatus === 429) throw new ResearchError('RATE_LIMITED', '京东评价请求受到限流，已暂停该渠道，请稍后再试。')
      throw new ResearchError('UPSTREAM_BROKEN', '京东评价请求返回 HTTP ' + data.reviewHttpStatus + '，未取得有效样本；页面的“暂无评价”不能证明商品没有评价。')
    }
    if (data.gate !== 'ok' || !data.loaded) throw new ResearchError('UPSTREAM_BROKEN', '未能确认京东页面或资料已加载，不能将此结果视为没有商品或评价。')
    if ((action === 'comments' ? data.comments : data.products).length === 0 && !data.emptyConfirmed) {
      throw new ResearchError('UPSTREAM_BROKEN', '京东没有返回有效资料，且未确认页面确实无结果。')
    }
    if (action === 'read' && (data.products.length !== 1 || data.products[0].id !== id)) {
      throw new ResearchError('UPSTREAM_BROKEN', '京东商品编号与请求目标不一致，请重新搜索后核对。')
    }
    const items: ResearchItem[] = action === 'comments' ? data.comments.slice(0, limit).map((row) => ({
      refId: options.ref(url), source: 'jd', kind: 'comment', url, parentKind: 'product', parentId: id,
      text: row.text, author: row.author, publishedAt: row.date, rating: row.rating, specs: row.specs, truncated: row.truncated,
    })) : data.products.slice(0, action === 'read' ? 1 : limit).map((row) => {
      let productUrl: string
      try { productUrl = row.url ? jdProductUrl(row.url) : 'https://item.jd.com/' + row.id + '.html' }
      catch { throw new ResearchError('UPSTREAM_BROKEN', '京东返回的商品来源链接无法核验，未采用该结果。') }
      if (new URL(productUrl).pathname !== '/' + row.id + '.html') throw new ResearchError('UPSTREAM_BROKEN', '京东搜索链接与商品编号不一致，未采用该结果。')
      return { refId: options.ref(productUrl), source: 'jd', kind: 'product', url: productUrl, productId: row.id, title: row.title,
        shop: row.shop, specs: row.specs, price: row.priceText ? { text: row.priceText, currency: 'CNY', basis: 'page_display', conditions: row.priceConditions } : undefined }
    })
    const warnings = action === 'comments'
      ? ['仅返回当前页面已加载的评价样本，不能视为全部评价；未取得的日期和评分留空。']
      : ['价格是采集时的页面展示价；规格、会员、优惠、配送地区和运费条件可能未完整展示，不能直接视为采购成本。']
    if (limit < requestedLimit) warnings.push('本次最多返回 ' + limit + ' 条，请求数量为 ' + requestedLimit + ' 条。')
    if (action === 'search') warnings.push('搜索商品链接尚未逐条验证可访问性，请读取详情后再比较商品；失效链接不代表商品已真实下架。')
    if (action !== 'comments' && items.some((item) => !item.price)) warnings.push('部分商品未读到展示价格，已留空。')
    if (action !== 'comments' && items.some((item) => !item.shop)) warnings.push('部分商品未读到店铺名称，已留空；未据此推断京东自营。')
    if (items.some((item) => item.truncated)) warnings.push('部分评价文字超过 2000 字，已标明截断。')
    return { items, scope: action === 'search' ? 'search_results' : action === 'read' ? 'product_details' : 'loaded_comments',
      completeness: 'partial', requestedLimit: action === 'read' ? undefined : requestedLimit, returnedCount: items.length, warnings,
      ...(action === 'comments' ? { loadedCount: items.length, reportedTotal: data.reportedTotal } : {}) }
  } catch (error) {
    if (options.signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
    if (timeout.aborted) throw new ResearchError('TIMEOUT', '京东查询超时，已停止等待。')
    throw error
  } finally {
    if (attempted) await options.run([...scope, 'close'], { profileId: options.profileId, source: 'jd', timeout: 5000 }).catch(() => undefined)
  }
}
