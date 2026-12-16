import { z } from 'zod'
import type { Page } from 'playwright-core'
import type { ResearchInput, ResearchItem, ResearchSourceResult } from './research-contract.js'
import type { ResearchBrowserRuntime } from './research-playwright.mjs'
import { ResearchError } from './research-runtime.mjs'
import type { TarsPageRunner } from './research-tars-contract.js'

export function suningProductUrl(target: string) {
  let url: URL
  try { url = new URL(target) } catch { throw new ResearchError('BAD_INPUT', '请使用搜索返回的商品引用或完整苏宁商品链接。') }
  if (url.protocol !== 'https:' || url.hostname !== 'product.suning.com' || url.port || url.username || url.password || !/^\/\d{10}\/\d{1,20}\.html$/.test(url.pathname)) {
    throw new ResearchError('BAD_INPUT', '请使用 product.suning.com 上的苏宁商品 HTTPS 链接。')
  }
  return url.origin + url.pathname
}

const productSchema = z.object({
  vendorId: z.string().regex(/^\d{10}$/), id: z.string().regex(/^\d{1,20}$/), url: z.string(),
  title: z.string().min(1).max(500), shop: z.string().max(200).optional(),
  priceText: z.string().max(100).optional(), priceConditions: z.string().max(500).optional(),
  specs: z.record(z.string(), z.string()).optional(),
})
const commentSchema = z.object({
  text: z.string().min(1).max(2000), author: z.string().max(100).optional(),
  date: z.string().max(100).optional(), rating: z.string().max(50).optional(), truncated: z.boolean().optional(),
})
export const suningSnapshotSchema = z.object({
  gate: z.enum(['ok', 'login', 'verification', 'rate_limited', 'not_found', 'unexpected']),
  loaded: z.boolean(), emptyConfirmed: z.boolean(),
  products: z.array(productSchema).max(30), comments: z.array(commentSchema).max(20),
  reportedTotal: z.string().max(100).optional(),
})
export type SuningSnapshot = z.infer<typeof suningSnapshotSchema>
export type SuningCandidate = { id: string; label: string; action: 'open_reviews' | 'more_reviews' }
export type SuningDecision = { action: 'click'; candidateId: string } | { action: 'finish' }
export type SuningDecide = (observation: {
  task: 'comments'; step: number; candidates: SuningCandidate[]; loadedCount: number
}, signal: AbortSignal) => Promise<SuningDecision>

/** Pure DOM reader. It never reads cookies, storage, scripts, or network payloads. */
export function collectSuningPage(action: 'search' | 'read' | 'comments', expectedPath: string, limit: number): SuningSnapshot {
  const visible = (element: Element | null): element is HTMLElement => element instanceof HTMLElement && !!element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden' && getComputedStyle(element).display !== 'none'
  const clean = (text: string | undefined, max = 500) => text?.replace(/\s+/g, ' ').trim().slice(0, max) || undefined
  const text = (root: ParentNode, selector: string, max = 500) => {
    for (const element of root.querySelectorAll(selector)) if (visible(element)) { const value = clean(element.innerText, max); if (value) return value }
    return undefined
  }
  const title = document.title
  const body = (document.body?.innerText ?? '').slice(0, 16_000)
  let gate: SuningSnapshot['gate'] = 'ok'
  if (/访问过于频繁|请求过于频繁|访问频次|请求太频繁/.test(title) || /^\s*(?:访问过于频繁|请求过于频繁)/.test(body)) gate = 'rate_limited'
  else if (/安全验证|访问验证|验证码/.test(title) || [...document.querySelectorAll('#captcha, .captcha-box, #verify, .verify-dialog')].some(visible)) gate = 'verification'
  else if (['passport.suning.com', 'loginst.suning.com'].includes(location.hostname) || /^(?:苏宁易购[-—\s]*)?(?:用户登录|会员登录|登录)[-—\s]*$/.test(title)) gate = 'login'
  else if (/商品不存在|商品已下架|您访问的商品不存在|页面不存在/.test(title) || [...document.querySelectorAll('.product-off, .error-page, .no-product')].some((element) => visible(element) && /不存在|已下架|失效/.test(element.innerText))) gate = 'not_found'
  else if ((action === 'search' ? location.hostname !== 'search.suning.com' : location.hostname !== 'product.suning.com') || location.pathname !== expectedPath) gate = 'unexpected'
  const blank: SuningSnapshot = { gate, loaded: false, emptyConfirmed: false, products: [], comments: [] }
  if (gate !== 'ok') return blank
  const validPrice = (value: string | undefined) => value?.match(/[¥￥]\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:\s*起)?/)?.[0]
  if (action === 'search') {
    const products: SuningSnapshot['products'] = []
    const seen = new Set<string>()
    for (const card of document.querySelectorAll('#product-list li.item-wrap')) {
      if (!visible(card)) continue
      const link = card.querySelector<HTMLAnchorElement>('.title-selling-point a[href]')
      const name = visible(link) ? clean(link.innerText) : undefined
      if (!link || !name) continue
      let url: URL
      try { url = new URL(link.href, location.href) } catch { continue }
      const match = /^\/(\d{10})\/(\d{1,20})\.html$/.exec(url.pathname)
      if (url.protocol !== 'https:' || url.hostname !== 'product.suning.com' || url.port || url.username || url.password || !match || card.id !== match[1] + '-' + match[2]) continue
      const key = match[1] + '/' + match[2]
      if (seen.has(key)) continue
      seen.add(key)
      products.push({ vendorId: match[1], id: match[2], url: url.origin + url.pathname, title: name,
        priceText: validPrice(text(card, '.price-box .def-price', 100)),
        priceConditions: text(card, '.price-box .price-desc, .price-box .price-tip, .sales-label', 500),
        shop: text(card, '.store-stock', 200) })
      if (products.length >= limit) break
    }
    const emptyConfirmed = [...document.querySelectorAll('.search-no-result, .no-result, #noResult, .search-empty')].some((element) => visible(element) && /没有找到|暂无商品|无相关商品|无搜索结果/.test(element.innerText))
    return { ...blank, loaded: products.length > 0 || emptyConfirmed, emptyConfirmed, products }
  }
  const name = text(document, '#itemDisplayName', 500)?.replace(/^自营\s*/, '')
  const identity = /^\/(\d{10})\/(\d{1,20})\.html$/.exec(location.pathname)
  if (!name || !identity) return blank
  if (action === 'read') {
    const specs: Record<string, string> = {}
    for (const element of document.querySelectorAll('#kernelParmeter li, #product-parameter li, .procon-param li')) {
      if (!visible(element)) continue
      const value = clean(element.innerText)
      const match = value && /^([^：:]{1,50})[：:]\s*(.{1,400})$/.exec(value)
      if (match && Object.keys(specs).length < 60) specs[match[1].trim()] = match[2].trim()
    }
    return { ...blank, loaded: true, products: [{ vendorId: identity[1], id: identity[2], url: location.origin + location.pathname, title: name,
      shop: text(document, '#chead_indexUrl', 200), specs,
      priceText: validPrice(text(document, '#mainPrice .mainprice, #promotionPrice .mainprice, .proinfo-price .mainprice', 100) ?? text(document, '#mainPrice, #promotionPrice', 100)),
      priceConditions: text(document, '.proinfo-price .price-desc, .proinfo-price .price-tip', 500) }] }
  }
  const root = [...document.querySelectorAll('#product-review, #J-review, #review-list, .rv-wrap, .rv-target-list')].find(visible)
  if (!root) return blank
  const comments: SuningSnapshot['comments'] = []
  const seen = new Set<string>()
  for (const row of root.querySelectorAll('.rv-target-list, .rv-item, .rv-list > li, .review-item, .comment-item')) {
    if (!visible(row)) continue
    const full = text(row, '.rv-target-topic .body-content, .rv-body, .rv-content, .review-content, .comment-content', 20_000)
    if (!full) continue
    const author = text(row, '.topic-avatar .username, .rv-user, .user-name, .author', 100)
    const date = text(row, '.rv-target-topic .body-info .date, .rv-date, .publish-time, .comment-time', 100)
    const key = [full, author, date].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    comments.push({ text: full.slice(0, 2000), author, date, truncated: full.length > 2000,
      rating: text(row, '.rv-score, .rating-text', 50) })
    if (comments.length >= limit) break
  }
  const totalLabel = text(root, '.rv-place-item li:first-child', 100)
  const reportedTotal = text(root, '.rv-total, .review-count, .total-count', 100) ?? totalLabel?.match(/^全部[（(]([\d万千+.]+)[）)]/)?.[1]
  // Zero placeholders are common before asynchronous review responses. Do not
  // declare empty without corroborating network evidence in the host adapter.
  const emptyConfirmed = [...root.querySelectorAll('.rv-empty, .review-empty, .no-reviews')].some((element) => visible(element) && /暂无评价|暂无评论|没有评价/.test(element.innerText)) && reportedTotal === '0'
  return { ...blank, loaded: comments.length > 0, comments, reportedTotal, emptyConfirmed }
}

const reviewControls = '#productCommTitle a, #pro_detail_tab a, #pro_detail_tab button, #pro_detail_tab [role="tab"], #product-review a, #product-review button, #J-review a, #J-review button, .rv-wrap a, .rv-wrap button'
async function reviewCandidates(page: Page) {
  return page.locator(reviewControls).evaluateAll((elements) => elements.flatMap<SuningCandidate>((element, index) => {
    if (!(element instanceof HTMLElement) || !element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') return []
    const label = element.innerText.replace(/\s+/g, ' ').trim()
    const href = element.getAttribute('href')
    if (href && !/^(?:#.*|javascript:\s*(?:void\(0\)|;)\s*;?)$/i.test(href)) return []
    if (/^(?:商品|用户|买家)?(?:评价|评论)(?:[（(][\d万千+.\s]+[）)])?$/.test(label)) return [{ id: String(index), label, action: 'open_reviews' as const }]
    if (/^(?:查看更多评价|查看更多评论|加载更多评价|加载更多评论|更多评价|更多评论)$/.test(label)) return [{ id: String(index), label, action: 'more_reviews' as const }]
    return []
  }).slice(0, 10))
}

export async function researchSuning(input: ResearchInput, options: {
  browser: ResearchBrowserRuntime; signal: AbortSignal; target?: string; ref: (url: string) => string; decide?: SuningDecide; tars?: TarsPageRunner
  timeoutMs?: number; settleMs?: number
}): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
  if (!['search', 'read', 'comments'].includes(input.action)) throw new ResearchError('BAD_INPUT', '苏宁调研动作无效。')
  const action = input.action as 'search' | 'read' | 'comments'
  const requestedLimit = input.limit ?? (action === 'search' ? 5 : 20)
  const limit = Math.min(requestedLimit, action === 'search' ? 30 : 20)
  const url = action === 'search' ? 'https://search.suning.com/' + encodeURIComponent(input.query!) + '/' : suningProductUrl(options.target!)
  const expectedPath = new URL(url).pathname
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 60_000)
  const signal = AbortSignal.any([options.signal, timeout])
  try {
    return await options.browser.withPage(signal, async (page) => {
      let httpFailure: number | undefined
      let reviewStatus: number | undefined
      page.on('response', (response) => {
        const request = response.request()
        if (request.isNavigationRequest() && request.frame() === page.mainFrame() && response.status() >= 400) httpFailure = response.status()
        const resource = new URL(response.url())
        // Rating totals, photos, helpful votes and replies are separate requests;
        // their success must never mask a failed primary review-list request.
        if (resource.hostname === 'review.suning.com' && /\/ajax\/(?:(?:cluster_)?review_lists?\/|review(?:\/|$))/.test(resource.pathname)) reviewStatus = response.status()
      })
      try { await page.goto(url, { waitUntil: 'domcontentloaded' }) }
      catch (error) {
        if (!/interrupted by another navigation|ERR_ABORTED/i.test(error instanceof Error ? error.message : '')) throw error
        await page.waitForLoadState('domcontentloaded', { timeout: 5000 })
      }
      // Only this bundled reader is evaluated; no model-authored script executes.
      const script = '(' + collectSuningPage.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(expectedPath) + ',' + limit + ')'
      const snapshot = async (): Promise<SuningSnapshot> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          signal.throwIfAborted()
          if (['passport.suning.com', 'loginst.suning.com'].includes(new URL(page.url()).hostname)) return { gate: 'login', loaded: false, emptyConfirmed: false, products: [], comments: [] }
          try { return suningSnapshotSchema.parse(await page.evaluate(script)) }
          catch (error) {
            // A retail page may navigate to login while the DOM is being read.
            // Wait/read once in the new document; never reload or re-request it.
            if (attempt || !/execution context was destroyed|cannot find context|most likely because of a navigation/i.test(error instanceof Error ? error.message : '')) throw error
            await page.waitForLoadState('domcontentloaded', { timeout: 5000 })
          }
        }
        throw new ResearchError('UPSTREAM_BROKEN', '苏宁页面仍在跳转，未取得有效资料。')
      }
      const validate = (data: SuningSnapshot) => {
        if (httpFailure === 429 || reviewStatus === 429 || data.gate === 'rate_limited') throw new ResearchError('RATE_LIMITED', '苏宁请求受到限流，已暂停该渠道，请稍后再试。')
        if (data.gate === 'verification') throw new ResearchError('PLATFORM_BLOCKED', '苏宁要求安全验证。', '请在调研渠道选择苏宁，由本人完成验证后重试。')
        if (data.gate === 'login') throw new ResearchError('NEED_LOGIN', '苏宁需要本人登录。', '请在调研渠道选择苏宁，打开专用浏览器完成登录后重试。')
        if (data.gate === 'not_found' || httpFailure === 404) throw new ResearchError('NOT_FOUND', '苏宁商品或页面不存在，请重新搜索。')
        if (httpFailure || (action === 'comments' && reviewStatus !== undefined && reviewStatus >= 400)) throw new ResearchError('UPSTREAM_BROKEN', '苏宁页面或评价请求失败，未取得有效资料；不能将失败视为没有商品或评价。')
        if (data.gate !== 'ok') throw new ResearchError('UPSTREAM_BROKEN', '苏宁页面与请求目标不符，未采用该结果。')
      }
      let data = await snapshot()
      validate(data)
      if (options.tars) {
        await options.tars({ page, source: 'suning', input, signal, observe: async () => {
          const next = await snapshot()
          validate(next)
          const count = action === 'comments' ? next.comments.length : next.products.length
          const confirmedEmpty = next.emptyConfirmed && (action !== 'comments' || (reviewStatus !== undefined && reviewStatus >= 200 && reviewStatus < 300))
          return { count, ready: action === 'read' ? next.loaded : count >= limit, empty: confirmedEmpty }
        } })
        data = await snapshot()
        validate(data)
      }
      if (action === 'comments' && !options.tars) {
        const attempted = new Set<string>()
        for (let step = 0; step < 4; step++) {
          signal.throwIfAborted()
          let candidates: SuningCandidate[] = []
          const controlsUntil = Date.now() + (options.settleMs ?? 6000)
          do {
            data = await snapshot()
            validate(data)
            candidates = (await reviewCandidates(page)).filter((candidate) => !attempted.has(candidate.action + ':' + candidate.label))
            if (candidates.length || data.comments.length || Date.now() >= controlsUntil) break
            signal.throwIfAborted()
            await page.waitForTimeout(250)
          } while (true)
          if (!candidates.length || data.comments.length >= limit) break
          const decision = options.decide
            ? await options.decide({ task: 'comments', step, candidates, loadedCount: data.comments.length }, signal)
            : { action: 'click' as const, candidateId: candidates[0].id }
          signal.throwIfAborted()
          if (decision.action === 'finish') break
          const candidate = candidates.find((entry) => entry.id === decision.candidateId)
          if (!candidate) throw new ResearchError('UPSTREAM_BROKEN', '浏览器决策未选择本次页面提供的评价入口，已停止。')
          const control = page.locator(reviewControls).nth(Number(candidate.id))
          if ((await control.innerText()).replace(/\s+/g, ' ').trim() !== candidate.label) throw new ResearchError('UPSTREAM_BROKEN', '评价入口已变化，请重新查询。')
          attempted.add(candidate.action + ':' + candidate.label)
          await control.click()
          data = await snapshot()
          validate(data)
          if (data.comments.length) break
        }
      }
      // Wait for actual data and also delayed login redirects. networkidle is
      // inappropriate on retail pages with long-lived tracking connections.
      const until = Date.now() + (options.settleMs ?? 6000)
      let stableSince = 0
      let previous = ''
      do {
        signal.throwIfAborted()
        data = await snapshot()
        validate(data)
        const current = JSON.stringify(data)
        if (current !== previous) { previous = current; stableSince = Date.now() }
        if (action === 'search' && (data.loaded || data.emptyConfirmed) && Date.now() - stableSince >= 2500) break
        if (Date.now() >= until) break
        await page.waitForTimeout(250)
      } while (true)
      if (action === 'comments' && data.emptyConfirmed && reviewStatus !== undefined && reviewStatus >= 200 && reviewStatus < 300) data.loaded = true
      else if (action === 'comments' && !data.comments.length) data.loaded = false
      if (!data.loaded) throw new ResearchError('UPSTREAM_BROKEN', '苏宁页面未返回可核验资料，可能尚未加载或页面结构已变化；不能视为没有商品或评价。')
      const items: ResearchItem[] = action === 'comments' ? data.comments.map((row) => ({
        refId: options.ref(url), source: 'suning', kind: 'comment', url, parentKind: 'product', parentId: expectedPath.slice(1, -5),
        text: row.text, author: row.author, publishedAt: row.date, rating: row.rating, truncated: row.truncated,
      })) : data.products.map((row) => {
        const productUrl = suningProductUrl(row.url)
        if (new URL(productUrl).pathname !== '/' + row.vendorId + '/' + row.id + '.html' || (action === 'read' && new URL(productUrl).pathname !== expectedPath)) throw new ResearchError('UPSTREAM_BROKEN', '苏宁商品身份与来源链接不一致。')
        return { refId: options.ref(productUrl), source: 'suning', kind: 'product', url: productUrl, productId: row.id, vendorId: row.vendorId,
          title: row.title, shop: row.shop, specs: row.specs,
          price: row.priceText ? { text: row.priceText, currency: 'CNY', basis: 'page_display', conditions: row.priceConditions } : undefined } as ResearchItem
      })
      const warnings = action === 'comments' ? ['仅返回网页实际加载的评价样本，不能视为全部评价；同款归集评价可能涉及其他规格，需核对样本日期和适用范围。'] : ['价格为采集时页面展示价，需结合规格、会员、优惠、地区和运费条件核对，不能直接视为采购成本。']
      if (action !== 'comments' && items.some((item) => !item.price)) warnings.push('部分商品未读到展示价格，已留空。')
      if (action !== 'comments' && items.some((item) => !item.shop)) warnings.push('部分商品未读到店铺，已留空。')
      if (limit < requestedLimit) warnings.push('本次最多返回 ' + limit + ' 条，请求数量为 ' + requestedLimit + ' 条。')
      if (options.tars && action !== 'read' && items.length < limit) warnings.push('浏览器执行结束，实际取得 ' + items.length + ' 条，请求 ' + requestedLimit + ' 条；数量不足不代表平台没有更多资料。')
      if (items.some((item) => item.truncated)) warnings.push('部分评价超过 2000 字，已标记截断。')
      return { items, scope: action === 'search' ? 'search_results' : action === 'read' ? 'product_details' : 'loaded_comments',
        completeness: 'partial', requestedLimit: action === 'read' ? undefined : requestedLimit, returnedCount: items.length, warnings,
        ...(action === 'comments' ? { loadedCount: items.length, reportedTotal: data.reportedTotal } : {}) }
    })
  } catch (error) {
    if (options.signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
    if (timeout.aborted) throw new ResearchError('TIMEOUT', '苏宁查询超时，已停止等待。')
    if (error instanceof ResearchError) throw error
    throw new ResearchError('UPSTREAM_BROKEN', '苏宁页面执行失败，未取得可核验资料。')
  }
}
