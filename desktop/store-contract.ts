import { z } from 'zod'

export const storeProductSchema = z.object({
  itemId: z.string().regex(/^\d{1,30}$/, '请输入闲鱼商品链接中的数字 ID'),
  title: z.string().trim().min(1).max(120), enabled: z.boolean(),
  price: z.number().min(0.01).max(1_000_000), floorPrice: z.number().min(0.01).max(1_000_000),
  facts: z.string().trim().min(1).max(6000), shipping: z.string().trim().min(1).max(1000),
  dispatch: z.string().trim().min(1).max(500), instructions: z.string().trim().max(2000),
  deliveryText: z.string().trim().max(1000).default(''),
}).strict().refine(p => p.floorPrice <= p.price, { message: '最低售价不能高于展示价格', path: ['floorPrice'] })
export type StoreProduct = z.infer<typeof storeProductSchema>
export const storeConfigSchema = z.object({
  products: z.array(storeProductSchema).max(50).refine(p => new Set(p.map(x => x.itemId)).size === p.length, '商品 ID 不能重复'),
  intervalSeconds: z.number().int().min(10).max(300).default(15),
}).strict()
export type StoreConfig = z.infer<typeof storeConfigSchema>
export type StoreMessage = { key: string; direction: 'buyer' | 'seller' | 'system'; text: string; time?: string; delivery?: 'confirmed' | 'pending' | 'failed'; systemKind?: 'notice' }
export type StoreConversation = {
  key: string; name: string; itemId?: string; assignedItemId?: string; messages: StoreMessage[]; unread: boolean;
  mode: 'auto' | 'human'; reason?: string; updatedAt: string;
}
export type StoreRecord = {
  id: string; at: string; conversationKey?: string; customer?: string; itemId?: string;
  action: 'reply' | 'delivery' | 'handoff' | 'start' | 'pause' | 'rules' | 'error';
  status: 'confirmed' | 'uncertain' | 'skipped' | 'done'; text: string; basis?: string;
}
export type StoreStatus = {
  platform?: 'xianyu' | 'suning' | 'taobao'; transport?: 'websocket' | 'browser';
  engineVersion?: string;
  state: 'stopped' | 'starting' | 'running' | 'blocked'; message: string;
  connected: boolean; account?: string; lastCheckedAt?: string; retryAfter?: string;
  config: StoreConfig; conversations: StoreConversation[]; records: StoreRecord[];
  diagnostic?: StoreDiagnostic;
  accountName?: string;
  sellerCandidate?: { account: string; name?: string; hasSavedData: boolean };
}
export type StoreDiagnostic = { at: string; checks: { label: string; ok: boolean; detail: string }[]; skipped: number; rejected: number; messageCount: number }
export const storeCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('status') }).strict(),
  z.object({ method: z.literal('save'), config: storeConfigSchema }).strict(),
  z.object({ method: z.literal('openBrowser') }).strict(),
  z.object({ method: z.literal('inspect') }).strict(),
  z.object({ method: z.literal('detectSeller') }).strict(),
  z.object({ method: z.literal('switchSeller'), account: z.string().regex(/^\d{1,30}$/), config: storeConfigSchema.optional() }).strict(),
  z.object({ method: z.literal('start') }).strict(),
  z.object({ method: z.literal('stop') }).strict(),
  z.object({ method: z.literal('takeover'), key: z.string().min(1).max(128), human: z.boolean() }).strict(),
  z.object({ method: z.literal('send'), key: z.string().min(1).max(128), text: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ method: z.literal('bindProduct'), key: z.string().min(1).max(128), itemId: z.string().regex(/^\d{1,30}$/) }).strict(),
])
export type StoreCommand = z.infer<typeof storeCommandSchema>
export type DesktopXianyuStore = { command(input: StoreCommand): Promise<StoreStatus> }

export type StoreThread = { key: string; name: string; account: string; itemId?: string; peerId?: string; orderUrl?: string; orderId?: string; messages: StoreMessage[]; signature: string }
export type StorePayment = { orderId: string; itemId: string; buyerId: string; amount: number; sellerAccount: string }
export const storeDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('reply'), text: z.string().trim().min(1).max(500),
    intent: z.enum(['question', 'bargain', 'purchase', 'other']),
    offerPrice: z.number().positive().optional(), basis: z.string().trim().min(1).max(400) }).strict(),
  z.object({ action: z.literal('handoff'), reason: z.string().trim().min(1).max(400) }).strict(),
])
export type StoreDecision = z.infer<typeof storeDecisionSchema>
export type StoreDecide = (product: StoreProduct, thread: StoreThread, signal: AbortSignal) => Promise<StoreDecision>
