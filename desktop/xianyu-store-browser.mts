import { createHash } from 'node:crypto'
import type { Page } from 'playwright-core'
import type { ResearchBrowserRuntime } from './research-playwright.mjs'
import { ResearchError } from './research-runtime.mjs'
import type { StoreDiagnostic, StoreMessage, StoreThread, StorePayment } from './xianyu-store-contract.js'

export class StoreBrowserError extends Error {
  constructor(public code: 'login' | 'verification' | 'rate_limited' | 'structure' | 'changed', message: string, public diagnostic?: StoreDiagnostic) { super(message) }
}
type PageSnapshot = {
  gate: 'ok' | 'login' | 'verification' | 'rate_limited' | 'structure'; account: string;
  conversations: { key: string; name: string; unread: boolean; active: boolean }[];
  activeKey?: string; itemId?: string; messages: StoreMessage[]; draft: string; signature: string;
  diagnostic?: StoreDiagnostic;
  peerId?: string; orderUrl?: string;
}
export interface StoreSession {
  scan(): Promise<PageSnapshot>
  read(key: string): Promise<StoreThread>
  send(thread: StoreThread, text: string, signal: AbortSignal): Promise<'confirmed' | 'uncertain' | 'changed'>
  show(): Promise<void>
  payment?(thread: StoreThread, itemId: string): Promise<StorePayment | null>
  sendIssue?(): string | undefined
}
export interface StoreBrowser {
  connected(): boolean
  open(): Promise<void>
  inspect?(signal: AbortSignal): Promise<PageSnapshot>
  session(signal: AbortSignal, task: (session: StoreSession) => Promise<void>): Promise<void>
}

/** Fixed DOM reader. No application stores, network interception, cookies or model-generated selectors.
 * CSS prefixes were observed in the site's public p_im-index.js (0.0.189).
 * DOM fingerprints are local identifiers, not platform session/message IDs. */
export function collectStorePage(): PageSnapshot {
  const visible = (el: Element): el is HTMLElement => el instanceof HTMLElement && !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const shown = (selector: string) => [...document.querySelectorAll(selector)].some(visible)
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
  const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16) }
  const diagnostic: StoreDiagnostic = { at: new Date().toISOString(), checks: [], skipped: 0, rejected: 0, messageCount: 0 }
  const check = (label: string, ok: boolean, detail: string) => diagnostic.checks.push({ label, ok, detail })
  const blank: PageSnapshot = { gate: 'structure', account: '', conversations: [], messages: [], draft: '', signature: '', diagnostic }
  const alerts = document.title + ' ' + [...document.querySelectorAll('h1,[role="alert"]')].filter(visible).map(el => el.innerText).join(' ')
  if (/访问过于频繁|操作太频繁|请求过于频繁|频控/.test(alerts)) return { ...blank, gate: 'rate_limited' }
  if (shown('iframe[src*="punish"], iframe[src*="captcha"], #nc_1_wrapper, #baxia-dialog-content') || /安全验证|滑动验证/.test(alerts)) return { ...blank, gate: 'verification' }
  if (location.hostname === 'passport.goofish.com' || shown('#alibaba-login-box,iframe[src*="passport.goofish.com/mini_login"]')) return { ...blank, gate: 'login' }
  if (location.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(location.hostname) || location.pathname !== '/im') return blank
  // Public p_layout.js uses user-order-container / nick, not userName.
  const accounts = [...document.querySelectorAll('header [class*="userName"], [class*="header"] [class*="userName"], [class*="user-order-container--"] [class*="nick--"]')].filter(visible).map(el => clean(el.innerText)).filter(value => value && !/^(登录|请登录|注册)$/.test(value))
  const account = new Set(accounts).size === 1 ? accounts[0] : ''
  check('登录账号', !!account, account ? '已识别当前页面账号' : '顶部账号区域未识别或存在多个账号标记')
  const listReady = shown('[class*="conversation-list--"], [class*="conv-list-container--"]')
  check('会话列表', listReady, listReady ? '已找到消息列表' : '消息列表尚未加载或结构未适配')
  if (!account || !listReady) return blank
  const nodes = [...document.querySelectorAll<HTMLElement>('[class*="conversation-item--"]')].filter(visible)
  for (const el of nodes) el.removeAttribute('data-shop-conversation')
  const candidates = nodes.slice(0, 100).flatMap(el => {
    const nameEl = el.querySelector<HTMLElement>('[data-nickname], [class*="title--"]') ?? [...el.querySelectorAll<HTMLElement>('div')].find(n => n.style.fontWeight === '500' && n.style.fontSize === '14px')
    const label = nameEl?.querySelector<HTMLElement>('[style*="text-overflow"]') ?? nameEl
    const name = clean(label?.innerText ?? '').slice(0, 100)
    const avatar = el.querySelector<HTMLImageElement>('img')?.getAttribute('src')?.split('?')[0] ?? ''
    // Require two visible identity components; never use list position as identity.
    const firstLine = el.innerText.trim().split('\n')[0].trim()
    if (/^(通知消息|系统通知|闲鱼通知|互动消息)$/.test(name || firstLine)) { diagnostic.skipped++; return [] }
    if (!name || !avatar) { diagnostic.rejected++; return [] }
    const key = 'dom-' + hash(account + '|' + name + '|' + avatar)
    return [{ key, name, unread: [...el.querySelectorAll('[class*="unread-badge--"],.ant-badge-count')].some(b => visible(b) && Number(clean(b.innerText)) > 0), active: el.className.includes('conversation-item-active--'), element: el }]
  })
  // Ambiguous identities disable those rows, not unrelated customers.
  const conversations = candidates.filter(c => { if (candidates.filter(x => x.key === c.key).length > 1) { diagnostic.rejected++; return false } return true }).map(({ element, ...c }) => { element.setAttribute('data-shop-conversation', c.key); return c })
  check('顾客会话', diagnostic.rejected === 0, `识别 ${conversations.length} 条，跳过通知 ${diagnostic.skipped} 条，未确认 ${diagnostic.rejected} 条`)
  const active = conversations.filter(c => c.active)
  if (active.length > 1) { check('当前会话', false, '多个会话同时被标为选中，暂停发送'); return { ...blank, gate: 'ok', account, conversations } }
  const panel = [...document.querySelectorAll<HTMLElement>('[class*="chat-main--"], [class*="chat-main-view--"]')].find(el => !!el.querySelector('[class*="message-topbar--"]'))
  const header = panel?.querySelector('[class*="message-topbar--"]')
  const peer = header?.querySelector<HTMLElement>('[class*="text1--"], [data-peer-name]')
  // The selected row may change before the old transcript disappears. Never pair them.
  const peerMatches = !!active[0] && !!peer && clean(peer.innerText) === active[0].name
  check('当前会话', peerMatches, peerMatches ? '列表与聊天标题一致' : '尚未选择顾客，或聊天标题与列表不一致')
  if (!peerMatches) return { ...blank, gate: 'ok', account, conversations }
  const rows = panel ? [...panel.querySelectorAll<HTMLElement>('[class*="message-row--"]')].filter(visible).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top) : []
  const counts = new Map<string, number>()
  const messages: StoreMessage[] = rows.slice(-40).map(row => {
    const textNode = row.querySelector<HTMLElement>('[class*="message-text--"]')
    const direction = textNode?.className.includes('message-text-right--') ? 'seller' : textNode?.className.includes('message-text-left--') ? 'buyer' : 'system'
    const text = clean(textNode?.innerText ?? row.innerText).slice(0, 4000)
    const stamp = clean(row.innerText.replace(textNode?.innerText ?? '', '')).slice(0, 150)
    const base = hash(direction + '|' + text + '|' + (direction === 'buyer' ? stamp : ''))
    const ordinal = (counts.get(base) ?? 0) + 1; counts.set(base, ordinal)
    const receipt = row.querySelector<HTMLElement>('[class*="read-status-text--"]')
    const failed = !!row.querySelector('img[src*="O1CN01AwDOT11DuugLfiVNJ"]')
    const delivery = direction === 'seller' ? failed ? 'failed' : receipt && visible(receipt) && /已读|未读|已送达/.test(receipt.innerText) ? 'confirmed' : 'pending' : undefined
    const systemKind = direction === 'system' && /恭喜新手卖家|闲鱼客服不会|谨防诈骗|请勿轻信/.test(text) ? 'notice' : undefined
    return { key: base + '-' + ordinal, direction, text, time: direction === 'buyer' ? stamp : undefined, delivery, systemKind }
  })
  // Bind only a unique visible item link in the active chat header. Unrelated recommendations are excluded.
  const itemIds = new Set<string>()
  const peers = new Set<string>(), orders = new Set<string>()
  for (const a of header?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []) {
    try {
      const u = new URL(a.href)
      if (u.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(u.hostname)) continue
      const peer = u.searchParams.get('userId'), order = u.searchParams.get('orderId')
      if (u.pathname === '/personal' && peer && /^\d+$/.test(peer)) peers.add(peer)
      if (u.pathname === '/order-detail' && order && /^\d+$/.test(order)) orders.add('https://www.goofish.com/order-detail?orderId=' + order)
    } catch { /* Not an authoritative identity/order link. */ }
  }
  // The product/order card is a sibling of the name bar on the actual page.
  // Never take order evidence from buyer messages or a side-panel recommendation.
  const controlLinks = [...(panel?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])].filter(a => visible(a) && !a.closest('[class*="message-row--"], [class*="message-list--"], [class*="message-list-reverse--"], [class*="right-panel-container--"], [class*="web-right-panel--"]'))
  for (const a of controlLinks) {
    try { const u = new URL(a.href); const order = u.searchParams.get('orderId'); if (u.protocol === 'https:' && ['goofish.com', 'www.goofish.com'].includes(u.hostname) && u.pathname === '/order-detail' && order && /^\d+$/.test(order)) orders.add('https://www.goofish.com/order-detail?orderId=' + order) } catch { /* Invalid link. */ }
  }
  for (const a of controlLinks) {
    try { const u = new URL(a.href); const id = u.searchParams.get('id'); if (['www.goofish.com', 'goofish.com'].includes(u.hostname) && u.pathname === '/item' && id && /^\d+$/.test(id)) itemIds.add(id) } catch { /* Invalid link is not evidence. */ }
  }
  const inputs = panel ? [...panel.querySelectorAll<HTMLTextAreaElement>('[class*="sendbox--"] textarea')].filter(visible) : []
  const draft = inputs.length === 1 ? inputs[0].value : ''
  diagnostic.messageCount = messages.length
  check('聊天消息', messages.length > 0, `已读取 ${messages.length} 条消息`)
  check('关联商品', itemIds.size === 1, itemIds.size === 1 ? '已取得唯一商品 ID' : '未取得唯一商品链接，需要手动关联')
  check('回复输入区', inputs.length === 1, inputs.length === 1 ? '已找到唯一输入框' : '输入区未加载或不唯一')
  return { gate: 'ok', account, conversations, activeKey: active[0]?.key, itemId: itemIds.size === 1 ? [...itemIds][0] : undefined,
    messages, draft, signature: hash(JSON.stringify(messages.map(m => [m.direction, m.key, m.text]))), diagnostic,
    peerId: peers.size === 1 ? [...peers][0] : undefined, orderUrl: orders.size === 1 ? [...orders][0] : undefined }
}
/** Payment comes only from a separate official order page, never chat text or the model. */
export function collectStorePayment(): StorePayment | null {
  const u = new URL(location.href), orderId = u.searchParams.get('orderId')
  if (u.protocol !== 'https:' || !['goofish.com', 'www.goofish.com'].includes(u.hostname) || u.pathname !== '/order-detail' || !orderId || !/^\d+$/.test(orderId)) return null
  const root = document.querySelector<HTMLElement>('main, #content')
  if (!root) return null
  const shown = (e: Element): e is HTMLElement => e instanceof HTMLElement && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'
  const status = [...root.querySelectorAll('[class*="titleBlack--"], [class*="trade-status--"]')].filter(shown).map(e => e.innerText.replace(/\s/g, ''))
  if (!status.some(s => /^(?:买家已付款[，,]?等待卖家发货|等待卖家发货|待发货)$/.test(s))) return null
  const text = root.innerText.replace(/\s+/g, '')
  if (!new RegExp('订单编号[：:]' + orderId + '(?!\\d)').test(text)) return null
  const sellerAction = [...root.querySelectorAll('button, [role="button"], [class*="button--"]')].filter(shown).some(e => /^(去发货|我要发货|发货)$/.test(e.innerText.trim()) && !e.hasAttribute('disabled') && e.getAttribute('aria-disabled') !== 'true')
  if (!sellerAction) return null
  const itemIds = new Set<string>(), buyerIds = new Set<string>()
  for (const a of [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(shown)) {
    const link = new URL(a.href)
    if (!['goofish.com', 'www.goofish.com'].includes(link.hostname)) continue
    const item = link.searchParams.get('id'), buyer = link.searchParams.get('userId')
    if (link.pathname === '/item' && item && /^\d+$/.test(item)) itemIds.add(item)
    if (link.pathname === '/personal' && buyer && /^\d+$/.test(buyer)) buyerIds.add(buyer)
  }
  const amounts = [...text.matchAll(/(?:实付款|实付金额)[：:]?[¥￥]?(\d+(?:\.\d{1,2})?)元?/g)].map(m => Number(m[1]))
  if (itemIds.size !== 1 || buyerIds.size !== 1 || amounts.length !== 1) return null
  const accountNames = [...document.querySelectorAll<HTMLElement>('[class*="user-order-container--"] [class*="nick--"], header [class*="userName"]')].filter(shown).map(e => e.innerText.trim()).filter(Boolean)
  if (new Set(accountNames).size !== 1) return null
  return { orderId, itemId: [...itemIds][0], buyerId: [...buyerIds][0], amount: amounts[0], sellerAccount: accountNames[0] }
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
/** Validate recipient, account, item, transcript and draft in the same browser task as the click. */
export function commitStoreReply(read: () => PageSnapshot, expected: { account: string; key: string; itemId?: string; signature: string; text: string; peerId?: string; orderUrl?: string }): 'clicked' | 'changed' | 'not_ready' | 'ambiguous' {
  const s = read()
  if (s.gate !== 'ok' || s.account !== expected.account || s.activeKey !== expected.key || s.itemId !== expected.itemId || s.signature !== expected.signature || s.draft !== expected.text || s.peerId !== expected.peerId || s.orderUrl !== expected.orderUrl) return 'changed'
  // The site's shared button component is a div (button--...), not necessarily a native button.
  const matches = [...document.querySelectorAll<HTMLElement>('[class*="sendbox-bottom--"] button, [class*="sendbox-bottom--"] [role="button"], [class*="sendbox-bottom--"] [class*="button--"]')].filter(b => b.innerText.trim() === '发送' && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden')
  const buttons = matches.filter(b => !matches.some(other => b !== other && b.contains(other)))
  if (buttons.length > 1) return 'ambiguous'
  if (!buttons.length) return 'not_ready'
  const button = buttons[0], style = getComputedStyle(button)
  if (button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true' || /disabled|loading/i.test(button.className) || style.pointerEvents === 'none' || style.cursor === 'not-allowed') return 'not_ready'
  button.click()
  return 'clicked'
}
export function createStoreBrowser(runtime: ResearchBrowserRuntime, options: { settleMs?: number; confirmationTimeoutMs?: number } = {}): StoreBrowser {
  let live: Page | undefined
  let needsRecovery = false
  async function snapshot(page: Page) {
    const s = await page.evaluate(collectStorePage)
    const messages = { login: '请在专用浏览器中登录闲鱼。', verification: '闲鱼要求安全验证，请由本人处理后重新开启托管。', rate_limited: '闲鱼限制访问，托管已停止并进入冷却。', structure: '无法确认消息页的账号或页面结构，已停止自动发送。' }
    if (s.gate !== 'ok') throw new StoreBrowserError(s.gate, s.gate === 'structure' ? (s.diagnostic?.checks.filter(c => !c.ok).map(c => c.detail).join('；') || messages.structure) : messages[s.gate], s.diagnostic)
    return s
  }
  return {
    connected: runtime.connected,
    async inspect(signal) {
      if (live && !live.isClosed()) return live.evaluate(collectStorePage)
      return runtime.withPage(signal, async page => {
        await page.goto('https://www.goofish.com/im', { waitUntil: 'domcontentloaded' })
        let s = await page.evaluate(collectStorePage)
        const end = Date.now() + 12_000
        while (s.gate === 'structure' && Date.now() < end) { signal.throwIfAborted(); await page.waitForTimeout(400); s = await page.evaluate(collectStorePage) }
        if (s.gate === 'ok' && !s.activeKey && s.conversations[0]) {
          await page.locator('[data-shop-conversation="' + s.conversations[0].key + '"]').click()
          await page.waitForTimeout(1000); s = await page.evaluate(collectStorePage)
        }
        return s
      })
    },
    async open() { if (live && !live.isClosed()) await live.bringToFront(); else await runtime.openLogin(needsRecovery ? undefined : 'https://www.goofish.com/im') },
    async session(signal, task) {
      await runtime.withPage(signal, async page => {
        live = page
        let sendIssue: string | undefined
        try {
          await page.goto('https://www.goofish.com/im', { waitUntil: 'domcontentloaded' })
          await page.waitForTimeout(options.settleMs ?? 1500)
          const readyUntil = Date.now() + 12_000
          while ((await page.evaluate(collectStorePage)).gate === 'structure' && Date.now() < readyUntil) {
            signal.throwIfAborted(); await page.waitForTimeout(400)
          }
          await snapshot(page)
          const read = async (key: string): Promise<StoreThread> => {
            signal.throwIfAborted()
            let s = await snapshot(page)
            if (!s.conversations.some(c => c.key === key)) throw new StoreBrowserError('changed', '该会话已不在当前消息列表，请回浏览器核实。')
            if (s.activeKey !== key) {
              await page.locator('[data-shop-conversation="' + key + '"]').click()
              await page.waitForTimeout(700)
              s = await snapshot(page)
            }
            const loadedUntil = Date.now() + 3000
            while ((s.activeKey !== key || !s.messages.length) && Date.now() < loadedUntil) {
              signal.throwIfAborted(); await page.waitForTimeout(200); s = await snapshot(page)
            }
            const c = s.conversations.find(c => c.key === key)
            if (s.activeKey !== key || !c || !s.messages.length) throw new StoreBrowserError('changed', '会话尚未完整加载，暂不发送。')
            return { key, name: c.name, account: s.account, itemId: s.itemId, peerId: s.peerId, orderUrl: s.orderUrl, messages: s.messages, signature: s.signature }
          }
          await task({
            scan: () => snapshot(page), read, show: () => page.bringToFront(),
            sendIssue: () => sendIssue,
            async payment(thread, itemId) {
              if (!thread.peerId || !thread.orderUrl) return null
              const payment = await runtime.withPage(signal, async orderPage => {
                await orderPage.goto(thread.orderUrl!, { waitUntil: 'domcontentloaded' }); await orderPage.waitForTimeout(1000)
                return orderPage.evaluate(collectStorePayment)
              })
              return payment?.itemId === itemId && payment.buyerId === thread.peerId && payment.sellerAccount === thread.account ? payment : null
            },
            async send(thread, text, operationSignal) {
              sendIssue = undefined
              operationSignal.throwIfAborted()
              const s = await snapshot(page)
              const mismatch = (s: PageSnapshot) => s.account !== thread.account ? '当前账号发生变化' : s.activeKey !== thread.key ? '当前顾客会话发生变化' : s.itemId !== thread.itemId || s.peerId !== thread.peerId || s.orderUrl !== thread.orderUrl ? '商品、买家或订单关联发生变化' : s.signature !== thread.signature ? '聊天消息发生变化，需要基于新消息回复' : undefined
              sendIssue = mismatch(s) ?? (s.draft.trim() ? '闲鱼输入框已有未发送草稿，请核对并清空或手动处理后再交回 AI' : undefined)
              if (sendIssue) return 'changed'
              const input = page.locator('[class*="chat-main--"] [class*="sendbox--"] textarea, [class*="chat-main-view--"] [class*="sendbox--"] textarea')
              if (await input.count() !== 1 || !await input.isEnabled()) { sendIssue = '闲鱼回复输入框未就绪或不唯一'; return 'changed' }
              await input.fill(text)
              const cleanupOwnDraft = async () => {
                try { const latest = await snapshot(page); if (latest.account === thread.account && latest.activeKey === thread.key && latest.draft === text) await input.fill('') } catch { /* Do not touch a different or unavailable page. */ }
              }
              // A pause, incoming message or manual navigation invalidates a generated response.
              const fresh = await snapshot(page)
              if (operationSignal.aborted || fresh.account !== thread.account || fresh.activeKey !== thread.key || fresh.itemId !== thread.itemId || fresh.signature !== thread.signature || fresh.peerId !== thread.peerId || fresh.orderUrl !== thread.orderUrl || fresh.draft !== text) {
                sendIssue = mismatch(fresh) ?? (operationSignal.aborted ? '已暂停自动发送' : '输入草稿在填写后被修改')
                await cleanupOwnDraft()
                return 'changed'
              }
              const before = fresh.messages.filter(m => m.direction === 'seller' && digest(m.text) === digest(text)).length
              // Exactly one click. An exception from this point is an uncertain delivery; never retry.
              try {
                operationSignal.throwIfAborted()
                const commitScript = '(' + commitStoreReply.toString() + ')(' + collectStorePage.toString() + ',' + JSON.stringify({ account: thread.account, key: thread.key, itemId: thread.itemId, signature: thread.signature, text, peerId: thread.peerId, orderUrl: thread.orderUrl }) + ')'
                let result: string = 'not_ready'
                const readyUntil = Date.now() + 1500
                while (result === 'not_ready' && Date.now() < readyUntil) {
                  operationSignal.throwIfAborted()
                  result = await page.evaluate(commitScript)
                  if (result === 'not_ready') await page.waitForTimeout(50)
                }
                if (result !== 'clicked') {
                  sendIssue = result === 'not_ready' ? '闲鱼发送控件未找到或尚未启用，未点击发送' : result === 'ambiguous' ? '发现多个发送入口，未点击发送' : '提交前会话、消息或草稿发生变化，未点击发送'
                  await cleanupOwnDraft(); return 'changed'
                }
                const end = Date.now() + (options.confirmationTimeoutMs ?? 8000)
                while (Date.now() < end) {
                  operationSignal.throwIfAborted()
                  const after = await snapshot(page)
                  if (after.account !== thread.account || after.activeKey !== thread.key) return 'uncertain'
                  if (after.messages.filter(m => m.direction === 'seller' && m.text === text && m.delivery === 'confirmed').length > before && !after.draft) return 'confirmed'
                  await page.waitForTimeout(Math.min(400, (options.confirmationTimeoutMs ?? 8000) / 4))
                }
              } catch { sendIssue = '发送执行中断，结果需要人工核实'; return 'uncertain' }
              sendIssue = '已点击发送，但未取得对应消息的送达回执，请在浏览器核实'
              return 'uncertain'
            },
          })
        } catch (e) {
          if (e instanceof StoreBrowserError && ['login', 'verification'].includes(e.code)) {
            needsRecovery = true
            throw new ResearchError(e.code === 'login' ? 'NEED_LOGIN' : 'PLATFORM_BLOCKED', e.message)
          }
          throw e
        } finally { live = undefined }
      })
    },
  }
}
