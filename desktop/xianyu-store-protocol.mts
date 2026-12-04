import { createHash, randomUUID } from 'node:crypto'
import { unpackMultiple } from 'msgpackr'
import type { StoreMessage, StorePayment } from './store-contract.js'

// Protocol vocabulary, not an imported third-party client implementation.
export const xianyuIm = {
  url: 'wss://wss-goofish.dingtalk.com/', appKey: '444e9908a51d1cb236a27862abc769c9',
  send: '/r/MessageSend/sendByReceiverScope', list: '/r/Conversation/listNewestPagination',
} as const
export type JsonObject = Record<string, any>
export const object = (v: unknown): JsonObject => v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : {}
export function parseObject(v: unknown): JsonObject {
  try { return typeof v === 'string' ? object(JSON.parse(v)) : object(v) } catch { return {} }
}
export function numericId(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v.replace(/@goofish$/, '') : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : ''
  return /^\d{1,30}$/.test(s) ? s : undefined
}
export function itemFromLink(link: unknown): string | undefined {
  try { const u = new URL(String(link)); return numericId(u.searchParams.get('itemId') ?? (u.pathname === '/item' || u.hostname === 'item' ? u.searchParams.get('id') : undefined)) } catch { return undefined }
}
export function orderFromLink(link: unknown): string | undefined {
  try { const u = new URL(String(link)); return numericId(u.searchParams.get('orderId') ?? u.searchParams.get('bizOrderId')) } catch { return undefined }
}
export function mtopSign(token: string, time: string, data: string) {
  return createHash('md5').update([token.split('_')[0], time, '34839810', data].join('&')).digest('hex')
}
export function decodeSync(data: unknown): JsonObject[] {
  if (typeof data !== 'string' || data.length > 2_000_000) throw new Error('闲鱼消息编码无法识别。')
  const values = unpackMultiple(Buffer.from(data, 'base64url')) as unknown[]
  return values.map(object)
}
export function contentText(content: unknown): string | undefined {
  const c = object(content)
  if (c.contentType === 1 && typeof c.text?.text === 'string') return c.text.text
  if (c.custom?.data && typeof c.custom.data === 'string') {
    const inner = parseObject(Buffer.from(c.custom.data, 'base64').toString('utf8'))
    if (inner.contentType === 1 && typeof inner.text?.text === 'string') return inner.text.text
  }
  return undefined
}
export type Incoming = { cid: string; sender: string; name?: string; itemId?: string; orderId?: string; message: StoreMessage; at: number }
export function parseIncoming(raw: unknown, self: string): Incoming | undefined {
  const body = object(object(raw)['1']), detail = object(body['10']), payload = object(object(body['6'])['3'])
  const cid = typeof body['2'] === 'string' ? body['2'] : ''
  const sender = numericId(detail.senderUserId) ?? numericId(object(body['1'])['1']) ?? numericId(body['1'])
  const id = numericId(body['3']) ?? (typeof body['3'] === 'string' && /^[\w@.-]{1,120}$/.test(body['3']) ? body['3'] : undefined)
  if (!/^[\w.-]{1,100}@goofish$/.test(cid) || !sender || !id) return undefined
  let content = parseObject(payload['5'])
  if (!Object.keys(content).length && typeof payload['1'] === 'string') content = parseObject(Buffer.from(payload['1'], 'base64').toString('utf8'))
  const text = contentText(content)
  const fallback = detail.reminderContent ?? payload['2']
  const at = Number(body['5'])
  if (!Number.isFinite(at) || at < 0) return undefined
  // Only decoded plain text is eligible for AI. Cards/media never masquerade as buyer text.
  const direction = sender === self ? 'seller' : text !== undefined ? 'buyer' : 'system'
  const link = detail.reminderUrl
  return { cid, sender, name: typeof detail.senderNick === 'string' ? detail.senderNick : typeof detail.reminderTitle === 'string' ? detail.reminderTitle : undefined,
    itemId: itemFromLink(link), orderId: orderFromLink(link), at,
    message: { key: 'im-' + id, direction, text: (text ?? (typeof fallback === 'string' ? fallback : '[图片、卡片或其他消息，请人工查看]')).slice(0, 4000), time: new Date(at).toISOString() } }
}
export function textRequest(cid: string, peer: string, self: string, text: string) {
  return [{ uuid: randomUUID(), cid, conversationType: 1,
    content: { contentType: 101, custom: { type: 1, data: Buffer.from(JSON.stringify({ contentType: 1, text: { text } })).toString('base64') } },
    redPointPolicy: 0, extension: { extJson: '{}' }, ctx: { appVersion: '1.0', platform: 'web' }, mtags: {}, msgReadStatusSetting: 1,
  }, { actualReceivers: [peer + '@goofish', self + '@goofish'] }]
}

/** Strict parser for known seller order component shapes. No recursive keyword/payment guessing. */
export function parsePaidOrder(data: unknown, expected: { orderId: string; itemId: string; buyerId: string; sellerId: string }): StorePayment | null {
  const d = object(data), components = Array.isArray(d.components) ? d.components : []
  const order = object(components.find((c: JsonObject) => c.render === 'orderInfoVO')?.data)
  const status = object(components.find((c: JsonObject) => ['statusInfo', 'orderStatusVO'].includes(c.render))?.data)
  const item = object(order.itemInfo)
  const orderId = numericId(d.orderId ?? order.orderId ?? order.bizOrderId)
  const seller = numericId(d.sellerId ?? order.sellerId ?? order.sellerUserId)
  const buyer = numericId(d.buyerId ?? order.buyerUserId ?? order.buyerId)
  const itemId = numericId(d.itemId ?? item.itemId)
  // Status text alone or a buyer's “已付款” message is never payment evidence.
  const code = String(d.orderStatus ?? status.orderStatus ?? '')
  // Numeric state codes differ between official and private APIs. Never borrow the official "2" mapping here.
  if (code !== 'WAIT_SELLER_SEND_GOODS') return null
  if ([d.refundStatus, order.refundStatus, status.refundStatus].some(v => v != null && !['0', '9', 'NONE'].includes(String(v)))) return null
  const rawAmount = d.actualPaidFee ?? order.actualPaidFee
  // This field is integer fen. Never guess whether a display string is yuan or fen.
  if (!/^\d+$/.test(String(rawAmount ?? ''))) return null
  const fen = Number(rawAmount)
  if (!Number.isSafeInteger(fen) || fen <= 0 || orderId !== expected.orderId || seller !== expected.sellerId || buyer !== expected.buyerId || itemId !== expected.itemId) return null
  return { orderId, itemId, buyerId: buyer, sellerAccount: seller, amount: fen / 100 }
}
