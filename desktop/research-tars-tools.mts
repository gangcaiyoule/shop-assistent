import type { Page } from 'playwright-core'
import { z } from 'zod'
import { ResearchError } from './research-runtime.mjs'

export const tarsActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('click'), x: z.number().int().nonnegative(), y: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('search'), x: z.number().int().nonnegative(), y: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('scroll'), direction: z.enum(['up', 'down']) }).strict(),
  z.object({ action: z.literal('dom_click'), label: z.string().min(1).max(100) }).strict(),
])

export function assertTarsPage(page: Page, source: 'suning' | 'xianyu') {
  const url = new URL(page.url())
  const allowed = source === 'xianyu' ? ['www.goofish.com', 'goofish.com'] : ['www.suning.com', 'search.suning.com', 'product.suning.com', 'review.suning.com']
  if (url.protocol !== 'https:' || !allowed.includes(url.hostname) || url.port || url.username || url.password) {
    throw new ResearchError('UPSTREAM_BROKEN', '浏览器页面已离开本次调研范围。')
  }
}

/** Coordinates are CSS pixels from a scale=css screenshot of this same page.
 * Hit-testing rechecks the actual element, never trusts model-provided labels.
 * Only reading controls and the original search query may be operated. */
export async function executeTarsAction(page: Page, raw: unknown, query: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted()
  const action = tarsActionSchema.parse(raw)
  if (action.action === 'scroll') {
    await page.mouse.wheel(0, action.direction === 'down' ? 650 : -650)
    return
  }
  const readControl = /^(?:商品|用户|买家)?(?:评价|评论)(?:[（(][\d万千+.\s]+[）)])?$|^(?:查看更多|加载更多|更多)(?:评价|评论)$|^(?:展开全文|展开描述|查看完整描述|关闭|我知道了)$|^(?:规格参数|商品详情|详细参数)$/
  let point: { x: number; y: number }
  if (action.action === 'dom_click') {
    if (!readControl.test(action.label)) throw new ResearchError('BAD_INPUT', '该入口不属于只读调研操作。')
    const element = page.getByText(action.label, { exact: true })
    if (await element.count() !== 1) throw new ResearchError('UPSTREAM_BROKEN', '页面入口不唯一，请重新观察。')
    const box = await element.boundingBox()
    if (!box) throw new ResearchError('UPSTREAM_BROKEN', '页面入口已不可见。')
    point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
  } else point = action
  const hit = await page.evaluate(({ x, y }) => {
    if (x >= innerWidth || y >= innerHeight) return null
    const node = document.elementFromPoint(x, y)
    const el = node?.closest('button,a,input,[role="button"],[role="tab"],label')
    if (!(el instanceof HTMLElement)) return null
    const field = el instanceof HTMLInputElement ? el : null
    return { label: (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
      search: !!field && !field.disabled && !field.readOnly && ['text', 'search'].includes(field.type) &&
        /搜索|search/i.test([field.placeholder, field.name, field.id, field.className, field.getAttribute('aria-label')].join(' ')),
      href: el instanceof HTMLAnchorElement ? el.getAttribute('href') : null,
      form: !!el.closest('form'), disabled: el.matches(':disabled,[aria-disabled="true"]') }
  }, point)
  if (!hit || hit.disabled) throw new ResearchError('BAD_INPUT', '操作位置没有可用的只读控件。')
  signal.throwIfAborted()
  if (action.action === 'search') {
    if (!query || !hit.search) throw new ResearchError('BAD_INPUT', '只能在搜索框输入本次原始关键词。')
    await page.mouse.click(point.x, point.y)
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText(query)
    signal.throwIfAborted()
    await page.keyboard.press('Enter')
  } else {
    if (hit.form || !readControl.test(hit.label) || (hit.href && !/^(?:#.*|javascript:\s*(?:void\(0\)|;)\s*;?)$/i.test(hit.href))) {
      throw new ResearchError('BAD_INPUT', '该控件不属于本次允许的只读操作。')
    }
    await page.mouse.click(point.x, point.y)
  }
}

/** Fixed page reader: no cookies, storage, form values or model-authored JS. */
export async function observeTarsDOM(page: Page) {
  return page.evaluate(() => {
    const controls = [...document.querySelectorAll('button,a,input,[role="button"],[role="tab"]')]
      .filter(el => el instanceof HTMLElement && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .slice(0, 100).map(el => {
        const box = el.getBoundingClientRect()
        return { role: el.tagName.toLowerCase(), label: (el instanceof HTMLInputElement ? el.placeholder : el.textContent || '').trim().slice(0, 100),
          x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
      })
    return { title: document.title, viewport: { width: innerWidth, height: innerHeight }, controls }
  })
}
