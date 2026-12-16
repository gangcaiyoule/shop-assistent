import { z } from 'zod'
import type { ResearchInput, ResearchItem, ResearchSourceResult } from './research-contract.js'
import type { ResearchBrowserRuntime } from './research-playwright.mjs'
import { ResearchError } from './research-runtime.mjs'
import type { TarsPageRunner } from './research-tars-contract.js'

export function xianyuProductUrl(target: string): string {
  let url: URL
  try { url = new URL(target) } catch { throw new ResearchError('BAD_INPUT', '请使用闲鱼搜索结果或完整商品链接。') }
  const ids = url.searchParams.getAll('id')
  if (url.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(url.hostname) || url.port || url.username || url.password || url.pathname !== '/item' || ids.length !== 1 || !/^\d{1,20}$/.test(ids[0])) {
    throw new ResearchError('BAD_INPUT', '请使用 www.goofish.com/item?id=数字 的闲鱼商品 HTTPS 链接。')
  }
  return 'https://www.goofish.com/item?id=' + ids[0]
}

export type XianyuCandidate = { id: string; action: 'search' | 'scroll' | 'expand'; label: string }
export type XianyuDecision = { action: 'act'; candidateId: string } | { action: 'finish' }
export type XianyuDecide = (observation: {
  task: 'search' | 'read'; step: number; searchSubmitted: boolean; loadedCount: number; requestedLimit: number; candidates: XianyuCandidate[]
}, signal: AbortSignal) => Promise<XianyuDecision>

const productSchema = z.object({
  id: z.string().regex(/^\d{1,20}$/), url: z.string().max(200), title: z.string().min(1).max(500),
  text: z.string().max(12000).optional(), priceText: z.string().max(100).optional(),
  conditions: z.string().max(500).optional(), seller: z.string().max(100).optional(),
  location: z.string().max(100).optional(), condition: z.string().max(100).optional(), truncated: z.boolean().optional(),
})
const snapshotSchema = z.object({
  gate: z.enum(['ok', 'login', 'verification', 'rate_limited', 'not_found', 'broken', 'unexpected']),
  emptyConfirmed: z.boolean(), products: z.array(productSchema).max(20),
  candidates: z.array(z.object({ id: z.string().max(6), action: z.enum(['search', 'scroll', 'expand']), label: z.string().max(100) })).max(20),
})
type Snapshot = z.infer<typeof snapshotSchema>

/** Bundled DOM reader only. No cookies, application state, scripts or login form values. */
export function collectXianyuPage(task: 'search' | 'read', expected: string, limit: number): Snapshot {
  const visible = (el: Element): el is HTMLElement => el instanceof HTMLElement && !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const clean = (value: string | undefined | null, max: number) => value?.replace(/\s+/g, ' ').trim().slice(0, max) || undefined
  const text = (root: ParentNode, selector: string, max: number) => {
    for (const el of root.querySelectorAll(selector)) if (visible(el) && !el.closest('aside, [class*="recommend"], [class*="guess"]')) {
      const value = clean(el.innerText, max)
      if (value) return value
    }
    return undefined
  }
  const content = document.querySelector('#content') ?? document.querySelector('main') ?? document.body
  const pageText = clean((content as HTMLElement).innerText, 30000) ?? ''
  const title = document.title
  const gateText = title + ' ' + (text(document, 'h1, [role="alert"], [class*="error"], [class*="empty"]', 1000) ?? '')
  const shown = (selector: string) => [...document.querySelectorAll(selector)].some(visible)
  let gate: Snapshot['gate'] = 'ok'
  if (/访问过于频繁|操作太频繁|请求过于频繁/.test(gateText)) gate = 'rate_limited'
  else if (shown('iframe[src*="punish"], iframe[src*="captcha"], #nc_1_wrapper, #baxia-dialog-content') || /安全验证|滑动验证|请完成验证/.test(gateText)) gate = 'verification'
  else if (location.hostname === 'passport.goofish.com' || location.pathname === '/login' || shown('#alibaba-login-box, iframe[src*="passport.goofish.com/mini_login"]')) gate = 'login'
  else if (/宝贝不存在|商品不存在|宝贝已删除|商品已删除/.test(gateText)) gate = 'not_found'
  else if (/网络不见了|网络异常|加载失败|系统繁忙/.test(gateText + pageText)) gate = 'broken'
  const url = new URL(location.href)
  if (gate === 'ok' && (!['www.goofish.com', 'goofish.com'].includes(url.hostname) || url.protocol !== 'https:' ||
      (task === 'read' ? url.pathname !== '/item' || url.searchParams.get('id') !== expected : !['/', '/search'].includes(url.pathname) || (url.pathname === '/search' && url.searchParams.get('q') !== expected)))) gate = 'unexpected'
  const blank: Snapshot = { gate, emptyConfirmed: false, products: [], candidates: [] }
  if (gate !== 'ok') return blank
  if (task === 'search' && url.pathname === '/') {
    // Only the site's header search field; never enumerate account form inputs.
    const inputs = [...document.querySelectorAll('input[class*="search-input"]')]
    blank.candidates = inputs.flatMap((el, i) => visible(el) ? [{ id: String(i), action: 'search' as const, label: '搜索闲鱼商品' }] : []).slice(0, 10)
    return blank
  }
  if (task === 'search') {
    blank.emptyConfirmed = /小闲鱼没有找到你想要的宝贝|没有找到相关宝贝|暂无搜索结果/.test(pageText)
    // Empty results can be followed by unrelated recommendations.
    if (blank.emptyConfirmed) return blank
    const recommendationHeading = [...content.querySelectorAll('p,h2,h3')].find((el) => visible(el) && /^(猜你喜欢|为你推荐)$/.test(el.innerText.trim()))
    const seen = new Set<string>()
    for (const card of content.querySelectorAll('a[href*="/item?"]')) {
      if (!visible(card) || card.closest('[class*="recommend"], [class*="guess"], aside') || (recommendationHeading && (recommendationHeading.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING))) continue
      let link: URL
      try { link = new URL(card.getAttribute('href')!, location.href) } catch { continue }
      const id = link.searchParams.get('id')
      if (link.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(link.hostname) || link.port || link.username || link.password || link.pathname !== '/item' || link.searchParams.getAll('id').length !== 1 || !id || !/^\d{1,20}$/.test(id) || seen.has(id)) continue
      const name = text(card, '[class*="main-title"], [class*="row1-wrap-title"], [class*="item-title"]', 500)
      if (!name) continue
      const price = text(card, '[class*="price-wrap"]', 100)?.replace(/\s/g, '')
      seen.add(id)
      blank.products.push({ id, url: 'https://www.goofish.com/item?id=' + id, title: name,
        priceText: price && /^[¥￥]\d[\d,]*(?:\.\d{1,2})?$/.test(price) ? price : undefined,
        seller: text(card, '[class*="seller-text"]', 100),
        condition: text(card, '[class*="row2-wrap-cpv"]', 100),
        location: text(card, '[class*="location"], [class*="area"]', 100),
      })
      if (blank.products.length >= limit) break
    }
    if (blank.products.length) blank.candidates.push({ id: 'scroll', action: 'scroll', label: '向下滚动一屏，读取更多搜索商品' })
    return blank
  }
  // Scope all detail fields to the main item; recommendations are never a fallback.
  const root = document.querySelector('[class*="item-main"], [class*="item-info"], [class*="detail-info"]')
  if (!root || !visible(root)) return blank
  const description = text(root, '[class*="item-desc"], [class*="desc--"], [class*="description"]', 12001)
  const name = text(root, 'h1, [class*="item-title"], [class*="title--"]', 500) ?? description?.slice(0, 200)
  if (!name) return blank
  const price = text(root, '[class*="price-wrap"], [class*="item-price"], [class*="price--"]', 100)?.replace(/\s/g, '')
  blank.products.push({ id: expected, url: 'https://www.goofish.com/item?id=' + expected, title: name,
    text: description?.slice(0, 12000), truncated: description ? description.length > 12000 : false,
    priceText: price && /^[¥￥]\d[\d,]*(?:\.\d{1,2})?$/.test(price) ? price : undefined,
    seller: text(root, '[class*="seller-name"], [class*="seller-text"], [class*="user-name"]', 100),
    location: text(root, '[class*="location"], [class*="area"]', 100),
    condition: text(root, '[class*="condition"], [class*="quality"]', 100),
    conditions: text(root, '[class*="delivery"], [class*="shipping"], [class*="freight"]', 500),
  })
  const controls = [...root.querySelectorAll('button, [role="button"]')]
  blank.candidates = controls.flatMap((el, i) => visible(el) && !el.closest('form, aside, [class*="recommend"], [class*="guess"]') && /^(展开全文|展开描述|查看完整描述)$/.test(el.innerText.trim()) ? [{ id: String(i), action: 'expand' as const, label: el.innerText.trim() }] : []).slice(0, 10)
  return blank
}

export async function researchXianyu(input: ResearchInput, options: {
  browser: ResearchBrowserRuntime; signal: AbortSignal; target?: string; ref: (url: string) => string; decide?: XianyuDecide; tars?: TarsPageRunner
  timeoutMs?: number; settleMs?: number
}): Promise<Omit<ResearchSourceResult, 'source' | 'status' | 'fetchedAt'>> {
  if (input.kind !== 'product' || !['search', 'read'].includes(input.action)) throw new ResearchError('UNSUPPORTED', '闲鱼仅支持商品搜索和详情。')
  const task = input.action as 'search' | 'read'
  const requestedLimit = input.limit ?? 5
  const limit = Math.min(requestedLimit, 20)
  const target = task === 'read' ? xianyuProductUrl(options.target!) : undefined
  const expected = task === 'search' ? input.query! : new URL(target!).searchParams.get('id')!
  if (!expected) throw new ResearchError('BAD_INPUT', '闲鱼搜索需要关键词。')
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 90_000)
  const signal = AbortSignal.any([options.signal, timeout])
  try {
    return await options.browser.withPage(signal, async (page) => {
      let httpFailure: number | undefined
      page.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.request().frame() === page.mainFrame() && response.status() >= 400) httpFailure = response.status()
      })
      await page.goto(target ?? 'https://www.goofish.com/', { waitUntil: 'domcontentloaded' })
      const script = '(' + collectXianyuPage.toString() + ')(' + JSON.stringify(task) + ',' + JSON.stringify(expected) + ',' + limit + ')'
      const observe = async () => {
        signal.throwIfAborted()
        const data = snapshotSchema.parse(await page.evaluate(script))
        if (httpFailure === 429 || data.gate === 'rate_limited') throw new ResearchError('RATE_LIMITED', '闲鱼请求受到限流，已暂停该渠道。')
        if (data.gate === 'verification') throw new ResearchError('PLATFORM_BLOCKED', '闲鱼要求安全验证。', '请在调研渠道打开闲鱼，由本人完成验证后重试。')
        if (data.gate === 'login') throw new ResearchError('NEED_LOGIN', '闲鱼需要本人登录。', '请在调研渠道打开闲鱼，由本人登录后重试。')
        if (httpFailure === 404 || data.gate === 'not_found') throw new ResearchError('NOT_FOUND', '闲鱼商品已删除或不存在。')
        if (httpFailure || data.gate !== 'ok') throw new ResearchError('UPSTREAM_BROKEN', '闲鱼页面未能正常加载或与请求目标不符，不能视为没有商品。')
        return data
      }
      const settle = async () => {
        const until = Date.now() + (options.settleMs ?? 8000)
        let data = await observe()
        // Allow delayed login/verification overlays to appear before returning data.
        let previous = '', stableSince = Date.now()
        do {
          await page.waitForTimeout(200)
          data = await observe()
          const current = JSON.stringify(data)
          if (previous !== current) { previous = current; stableSince = Date.now() }
          if ((data.products.length || data.emptyConfirmed || data.candidates.some(c => c.action === 'search')) && Date.now() - stableSince >= Math.min(options.settleMs ?? 1500, 1500)) break
        } while (Date.now() < until)
        return data
      }
      let data = await settle()
      const products = new Map<string, z.infer<typeof productSchema>>()
      if (options.tars) {
        await options.tars({ page, source: 'xianyu', input, signal, observe: async () => {
          const next = await observe()
          for (const row of next.products) products.set(row.id, row)
          const ready = task === 'read'
            ? products.size > 0 && !next.candidates.some(candidate => candidate.action === 'expand')
            : products.size >= limit
          return { count: products.size, ready, empty: next.emptyConfirmed }
        } })
        data = await observe()
      }
      let searchSubmitted = task === 'read' || (!!options.tars && new URL(page.url()).pathname === '/search' && new URL(page.url()).searchParams.get('q') === expected)
      const attempted = new Set<string>()
      for (let step = 0; !options.tars && step < 5; step++) {
        for (const row of data.products) products.set(row.id, row)
        if (data.emptyConfirmed || (products.size >= limit && searchSubmitted)) break
        const candidates = data.candidates.filter(c => c.action === 'scroll' || !attempted.has(c.action + ':' + c.id))
        if (!candidates.length) break
        const decision = options.decide ? await options.decide({ task, step, searchSubmitted, loadedCount: products.size, requestedLimit: limit, candidates }, signal)
          : { action: 'act' as const, candidateId: candidates[0].id }
        signal.throwIfAborted()
        if (decision.action === 'finish') break
        const candidate = candidates.find(c => c.id === decision.candidateId)
        if (!candidate) throw new ResearchError('UPSTREAM_BROKEN', 'AI 未选择本次页面的有效操作，已停止。')
        // Re-observe before applying an index selected from an earlier page state.
        const fresh = await observe()
        if (!fresh.candidates.some(c => c.id === candidate.id && c.action === candidate.action && c.label === candidate.label)) throw new ResearchError('UPSTREAM_BROKEN', '闲鱼页面操作入口已变化，请重新查询。')
        attempted.add(candidate.action + ':' + candidate.id)
        if (candidate.action === 'search') {
          if (searchSubmitted) throw new ResearchError('UPSTREAM_BROKEN', '闲鱼搜索未进入结果页，已停止重复提交。')
          const field = page.locator('input[class*="search-input"]').nth(Number(candidate.id))
          await field.fill(expected)
          await field.press('Enter')
          await page.waitForURL(url => url.pathname === '/search' && url.searchParams.get('q') === expected, { timeout: 15_000 })
          searchSubmitted = true
        } else if (candidate.action === 'scroll') await page.mouse.wheel(0, 700)
        else {
          const control = page.locator('[class*="item-main"], [class*="item-info"], [class*="detail-info"]').first().locator('button, [role="button"]').nth(Number(candidate.id))
          if ((await control.innerText()).trim() !== candidate.label) throw new ResearchError('UPSTREAM_BROKEN', '闲鱼描述入口已变化。')
          await control.click()
        }
        data = await settle()
      }
      data = await observe()
      for (const row of data.products) products.set(row.id, row)
      if ((!searchSubmitted || !products.size) && !data.emptyConfirmed) throw new ResearchError('UPSTREAM_BROKEN', '未读到可核验的闲鱼商品，页面可能尚未加载或结构已变化。')
      const items: ResearchItem[] = [...products.values()].slice(0, task === 'read' ? 1 : limit).map(row => {
        const url = xianyuProductUrl(row.url)
        if (new URL(url).searchParams.get('id') !== row.id || (task === 'read' && url !== target)) throw new ResearchError('UPSTREAM_BROKEN', '闲鱼商品身份与来源不一致。')
        return { refId: options.ref(url), source: 'xianyu', kind: 'product', productId: row.id, url, title: row.title, text: row.text,
          author: row.seller, location: row.location, condition: row.condition, truncated: row.truncated,
          price: row.priceText ? { text: row.priceText, currency: 'CNY', basis: 'page_display', conditions: row.conditions } : undefined }
      })
      const warnings = ['闲鱼标价不代表成交价或完整设备价格，需核对型号、成色、配件、定金、运费和自提条件；想要数不代表销量。', '仅采集网页文字和已加载商品，不包含图片理解、卖家信用评价或留言。']
      if (items.some(row => !row.price)) warnings.push('部分商品未读到明确标价，已留空。')
      if (requestedLimit > limit) warnings.push('本次最多返回 ' + limit + ' 条商品。')
      if (options.tars && task === 'search' && items.length < limit) warnings.push('浏览器执行结束，实际取得 ' + items.length + ' 条，请求 ' + requestedLimit + ' 条；数量不足不代表平台没有更多商品。')
      return { items, scope: task === 'search' ? 'search_results' : 'product_details', completeness: 'partial', requestedLimit: task === 'search' ? requestedLimit : undefined, returnedCount: items.length, warnings }
    })
  } catch (error) {
    if (options.signal.aborted) throw new ResearchError('CANCELLED', '调研已停止。')
    if (timeout.aborted) throw new ResearchError('TIMEOUT', '闲鱼页面操作超时。')
    if (error instanceof ResearchError) throw error
    throw new ResearchError('UPSTREAM_BROKEN', '闲鱼浏览器操作未能完成，请检查页面后重试。')
  }
}
