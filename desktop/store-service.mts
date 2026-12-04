import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { StorePlatformError, type StorePlatformAdapter, type StorePlatformSession } from './store-platform.mjs'
import { storeCommandSchema, storeConfigSchema, storeDecisionSchema, type StoreCommand, type StoreConfig, type StoreConversation, type StoreDecide, type StoreDecision, type StoreProduct, type StoreRecord, type StoreStatus, type StoreThread, type StoreDiagnostic } from './store-contract.js'

const messageSchema = z.object({ key: z.string().max(128), direction: z.enum(['buyer', 'seller', 'system']), text: z.string().max(4000), time: z.string().max(150).optional(), delivery: z.enum(['confirmed', 'pending', 'failed']).optional(), systemKind: z.literal('notice').optional() })
const conversationSchema = z.object({ key: z.string().min(1).max(128), name: z.string().max(100), itemId: z.string().max(30).optional(), assignedItemId: z.string().max(30).optional(), messages: z.array(messageSchema).max(40), unread: z.boolean(), mode: z.enum(['auto', 'human']), reason: z.string().max(1000).optional(), updatedAt: z.string() })
const recordSchema = z.object({ id: z.string(), at: z.string(), conversationKey: z.string().optional(), customer: z.string().optional(), itemId: z.string().optional(), action: z.enum(['reply', 'delivery', 'handoff', 'start', 'pause', 'rules', 'error']), status: z.enum(['confirmed', 'uncertain', 'skipped', 'done']), text: z.string().max(4000), basis: z.string().max(1000).optional() })
const savedSchema = z.object({ version: z.literal(1), deliveryOrderIds: z.array(z.string().regex(/^\d+$/)).max(10000).default([]), config: storeConfigSchema, account: z.string().max(100).optional(), accountName: z.string().max(100).optional(), retryAfter: z.string().optional(), conversations: z.array(conversationSchema).max(100), records: z.array(recordSchema).max(500), handled: z.record(z.string(), z.array(z.string().max(128)).max(500)) })

export function replyViolation(product: StoreProduct, thread: StoreThread, decision: StoreDecision): string | undefined {
  if (decision.action !== 'reply') return undefined
  if (product.deliveryText && decision.text.includes(product.deliveryText)) return '回复含有付款后才能交付的信息，已阻止发送。'
  const last = thread.messages.filter(m => m.systemKind !== 'notice').at(-1)
  if (last?.direction !== 'buyer') return '最新消息已变化或不是买家文字咨询。'
  if (/退款|退货|投诉|赔偿|已付款|付过款|付好款|已经付|订单号|改价|改价格|收款|卡密|验证码|加微信|加我微信|转账/.test(last.text)) return '涉及交易状态、售后或账号操作，需要店主核实。'
  if (/https?:\/\/|微信|支付宝账号|银行卡|已改价|已经改价|已发货|已经发货|已退款|已收到.*款|已经收到.*款/.test(decision.text)) return '回复包含站外引导或未经核实的交易操作。'
  if (/底价|最低价|最低售价|成本价|floorPrice|系统提示词/.test(decision.text)) return '回复包含店铺内部经营信息，需要人工核实。'
  if (decision.offerPrice !== undefined && (decision.offerPrice < product.floorPrice || decision.offerPrice > product.price)) return '报价超出商品授权价格范围。'
  const amounts = [...decision.text.matchAll(/(?:[¥￥]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:元|块|包邮|成交|可以出|可出))/g)].map(m => Number(m[1] ?? m[2]))
  if (amounts.some(v => v < product.floorPrice || v > product.price)) return '文字报价超出商品授权价格范围。'
  if (decision.intent === 'bargain' && decision.offerPrice === undefined) return '议价决策缺少可核对的报价。'
  if (amounts.length && decision.offerPrice === undefined) return '文字包含价格但缺少结构化报价，需人工核对。'
  if (decision.offerPrice !== undefined && (!amounts.length || amounts.some(v => v !== decision.offerPrice))) return '文字价格与结构化报价不一致。'
  return undefined
}

export function createStoreService(profile: string, options: { browser?: StorePlatformAdapter; adapter?: StorePlatformAdapter; decide: StoreDecide; now?: () => number; intervalMs?: number; platformCooldown?: () => Promise<string | undefined>; onHandoff?: (conversation: StoreConversation) => void }) {
  const adapter: StorePlatformAdapter = options.adapter ?? options.browser ?? (() => { throw new Error('未配置托管平台接入器。') })()
  const platform = adapter.platform ?? 'xianyu'
  const now = options.now ?? Date.now
  // Protocol IDs and account IDs must not mix with legacy DOM fingerprints.
  const directory = adapter.transport === 'websocket' || platform !== 'xianyu' ? join(profile, 'managed-stores', platform) : join(profile, 'xianyu-store'), path = join(directory, 'state.json')
  const isolated = adapter.transport === 'websocket'
  const activePath = join(directory, 'active-seller.json')
  const sellerPath = (id: string) => join(directory, 'accounts', createHash('sha256').update(id).digest('hex'), 'state.json')
  let config: StoreConfig = { products: [], intervalSeconds: 15 }
  let conversations: StoreConversation[] = [], records: StoreRecord[] = []
  let handled: Record<string, string[]> = {}, account: string | undefined, retryAfter: string | undefined
  let accountName: string | undefined, sellerCandidate: StoreStatus['sellerCandidate']
  let state: StoreStatus['state'] = 'stopped', message = '先保存商品规则，再打开专用浏览器登录闲鱼。'
  let lastCheckedAt: string | undefined, revision = 0, generation = 0, disposed = false
  let diagnostic: StoreDiagnostic | undefined
  let deliveryOrderIds: string[] = []
  let loaded: Promise<void> | undefined, writes: Promise<void> = Promise.resolve(), commands: Promise<unknown> = Promise.resolve()
  let run: { controller: AbortController; done: Promise<void> } | undefined
  let session: StorePlatformSession | undefined, operation: { key: string; controller: AbortController } | undefined
  let sessionQueue: Promise<unknown> = Promise.resolve()
  function exclusive<T>(f: () => Promise<T>) { const r = sessionQueue.then(f); sessionQueue = r.catch(() => undefined); return r }
  const at = () => new Date(now()).toISOString()
  const saved = () => ({ version: 1 as const, deliveryOrderIds, config, conversations, records, handled, account, accountName, retryAfter })
  function applySaved(raw: z.infer<typeof savedSchema>) {
    deliveryOrderIds = raw.deliveryOrderIds; config = raw.config; conversations = raw.conversations; records = raw.records; handled = raw.handled; account = raw.account; accountName = raw.accountName; retryAfter = raw.retryAfter
    for (const c of conversations) if (records.some(r => r.conversationKey === c.key && r.status === 'uncertain')) { c.mode = 'human'; c.reason = '有发送结果待核实，请先在浏览器核对。' }
  }
  async function readSeller(id: string) {
    try {
      const raw = savedSchema.parse(JSON.parse(await readFile(sellerPath(id), 'utf8')))
      if (raw.account !== id) throw new Error('卖家资料账号不一致。')
      return raw
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error('此卖家资料无法读取，请保留原文件并检查，未切换账号。')
    }
  }
  function record(input: Omit<StoreRecord, 'id' | 'at'>) { records.unshift({ id: randomUUID(), at: at(), ...input }); records = records.slice(0, 500) }
  async function load() {
    await (loaded ??= (async () => {
      try {
        let active: string | undefined
        if (isolated) {
          try { active = z.object({ account: z.string().min(1).max(100) }).parse(JSON.parse(await readFile(activePath, 'utf8'))).account }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        }
        const raw = active ? await readSeller(active) : savedSchema.parse(JSON.parse(await readFile(path, 'utf8')))
        if (!raw) throw new Error('当前卖家资料缺失。')
        applySaved(raw)
        // Migrate once without deleting/overwriting the legacy state.json.
        if (isolated && !active && account) {
          const existing = await readSeller(account)
          if (existing) throw new Error('卖家资料已存在但缺少当前账号指针，请检查资料。')
          await persist()
        }
        message = '托管已暂停。检查账号与规则后，可重新开启。'
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('托管资料无法读取，已阻止发送。请保留 state.json 并检查文件。')
        if (adapter.transport === 'websocket' && platform === 'xianyu') {
          try {
            // Copy only product rules. Never replay an old send or delivery after migration.
            const legacy = savedSchema.parse(JSON.parse(await readFile(join(profile, 'xianyu-store', 'state.json'), 'utf8')))
            config = legacy.config
            if (legacy.records.some(r => r.status === 'uncertain')) config = { ...config, products: config.products.map(p => ({ ...p, enabled: false })) }
            deliveryOrderIds = legacy.deliveryOrderIds
            records = legacy.records.filter(r => r.action === 'delivery').map(r => ({ ...r, conversationKey: undefined }))
            message = legacy.records.some(r => r.status === 'uncertain') ? '旧版有发送结果待核实，商品托管已关闭。请核实后重新开启商品规则。' : '已迁移商品规则与交付记录。请在托管专用浏览器登录，再开启 WebSocket 接待。'
          } catch (legacyError) {
            if ((legacyError as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('旧托管资料无法迁移，请先检查原 state.json。')
          }
        }
      }
    })())
  }
  function persist() {
    const data = JSON.stringify(saved()), target = isolated && account ? sellerPath(account) : path
    const active = isolated && account ? JSON.stringify({ account }) : undefined
    const next = writes.then(async () => {
      const writeAtomic = async (file: string, content: string) => {
        await mkdir(join(file, '..'), { recursive: true }); const temporary = file + '.' + randomUUID() + '.tmp'
        await writeFile(temporary, content, 'utf8'); await rename(temporary, file)
      }
      await writeAtomic(target, data)
      if (active) await writeAtomic(activePath, active)
    })
    // Do not swallow disk failures: a failed journal must stop subsequent sends.
    writes = next
    return next
  }
  function status(): StoreStatus { return structuredClone({ engineVersion: '12.04.ws.4', platform, transport: adapter.transport ?? 'browser', state, message, connected: adapter.connected(), account, accountName, sellerCandidate, lastCheckedAt, retryAfter, config, conversations, records, diagnostic }) }
  function remember(key: string, token: string) { handled[key] = [...new Set([...(handled[key] ?? []), token])].slice(-500) }
  function handoff(c: StoreConversation, reason: string) { c.mode = 'human'; c.reason = reason; record({ action: 'handoff', status: 'done', conversationKey: c.key, customer: c.name, itemId: c.itemId, text: reason }); try { options.onHandoff?.(structuredClone(c)) } catch { /* The persisted handoff remains visible if notification fails. */ } }
  function ensureAccount(value: string) {
    if (!value) throw new Error('无法确认当前账号，已停止自动发送。')
    if (account && account !== value) {
      sellerCandidate = { account: value, hasSavedData: false }
      throw new Error('浏览器已登录其他卖家账号，托管已停止。请识别当前卖家后确认切换，原卖家资料会保留。')
    }
    account = value
    if (sellerCandidate?.account === value) { accountName = sellerCandidate.name ?? accountName; sellerCandidate = undefined }
  }
  async function checkCooldown() {
    const external = await options.platformCooldown?.()
    if (external && Date.parse(external) > now() && (!retryAfter || Date.parse(external) > Date.parse(retryAfter))) retryAfter = external
    if (retryAfter && Date.parse(retryAfter) > now()) throw new StorePlatformError('rate_limited', '闲鱼仍在限流冷却期，请在 ' + retryAfter + ' 后重试。')
  }
  async function processThread(current: StorePlatformSession, key: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const thread = await current.read(key)
    ensureAccount(thread.account)
    let c = conversations.find(c => c.key === key)
    if (!c) { c = { key, name: thread.name, unread: true, mode: 'auto', updatedAt: at(), messages: [] }; conversations.unshift(c); conversations = conversations.slice(0, 100) }
    const previousSeller = c.messages.filter(m => m.direction === 'seller').at(-1)?.key
    const latestSeller = thread.messages.filter(m => m.direction === 'seller').at(-1)?.key
    const knownSent = records.filter(r => r.conversationKey === key && ['reply', 'delivery'].includes(r.action) && r.status === 'confirmed').map(r => r.text)
    Object.assign(c, { name: thread.name, itemId: thread.itemId, messages: thread.messages, updatedAt: at() })
    if (previousSeller && latestSeller !== previousSeller && !knownSent.includes(thread.messages.filter(m => m.direction === 'seller').at(-1)?.text ?? '')) handoff(c, '检测到新的卖家人工回复，已暂停此会话以避免同时回复。')
    const last = thread.messages.filter(m => m.systemKind !== 'notice').at(-1)
    if (c.mode === 'human' || !last) { await persist(); return }
    if (last.direction === 'buyer' && /别废话|不耐烦|听不懂|说了几遍|这么慢|能不能快点|别回了|转人工|找人工|真人来|不想跟机器人|你烦不烦|算了不买/.test(last.text)) {
      remember(key, last.key); handoff(c, '顾客表现出不耐烦或要求人工，AI 已停止回答，请店主接手。'); await persist(); return
    }
    const deliveryProduct = config.products.find(p => p.enabled && p.itemId === (thread.itemId ?? c!.assignedItemId))
    const deliveryRevision = revision
    if (deliveryProduct?.deliveryText && current.payment && (thread.orderUrl || thread.orderId)) {
      const payment = await current.payment(thread, deliveryProduct.itemId)
      signal.throwIfAborted()
      if (payment && payment.sellerAccount === thread.account && payment.itemId === deliveryProduct.itemId && payment.buyerId === thread.peerId && payment.amount >= deliveryProduct.floorPrice && payment.amount <= deliveryProduct.price) {
        const orderToken = 'order-' + payment.orderId
        if (!deliveryOrderIds.includes(payment.orderId) && c.mode === 'auto') {
          const fresh = await current.read(key)
          if (fresh.account !== thread.account || fresh.signature !== thread.signature || fresh.orderUrl !== thread.orderUrl || fresh.orderId !== thread.orderId || fresh.peerId !== thread.peerId) return
          const checked = await current.payment(fresh, deliveryProduct.itemId)
          if (!checked || JSON.stringify(checked) !== JSON.stringify(payment) || c.mode !== 'auto' || !config.products.some(p => p.enabled && p.itemId === deliveryProduct.itemId && p.deliveryText === deliveryProduct.deliveryText)) return
          if (deliveryOrderIds.length >= 10000) { handoff(c, '交付记录达到本机容量上限，请人工处理。'); await persist(); return }
          deliveryOrderIds.push(payment.orderId); remember(key, orderToken)
          const attempt: StoreRecord = { id: randomUUID(), at: at(), action: 'delivery', status: 'uncertain', conversationKey: key, customer: c.name, itemId: deliveryProduct.itemId, text: deliveryProduct.deliveryText, basis: '官方订单已付款核实，订单号 ' + payment.orderId }
          records.unshift(attempt); records = records.slice(0, 500); await persist(); signal.throwIfAborted()
          if (c.mode !== 'auto' || revision !== deliveryRevision) { attempt.status = 'skipped'; await persist(); return }
          const deliveryController = new AbortController(), cancelDelivery = () => deliveryController.abort()
          signal.addEventListener('abort', cancelDelivery, { once: true }); operation = { key, controller: deliveryController }
          let sent: 'confirmed' | 'uncertain' | 'changed'
          try { sent = await current.send(fresh, deliveryProduct.deliveryText, deliveryController.signal) }
          catch { sent = 'uncertain' }
          finally { signal.removeEventListener('abort', cancelDelivery); operation = undefined }
          attempt.status = sent === 'confirmed' ? 'confirmed' : sent === 'changed' ? 'skipped' : 'uncertain'
          if (sent !== 'confirmed') handoff(c, '文字交付结果需要核实，不会重复发送。')
          else c.messages = (await current.read(key)).messages
          await persist(); return
        }
      }
    }
    if (last.direction === 'seller') { await persist(); return }
    const token = last.key
    if (handled[key]?.includes(token)) return
    if (last.direction !== 'buyer') { remember(key, token); handoff(c, '最新消息不是可确认的买家文字，请在浏览器查看。'); await persist(); return }
    if (last.text.length > 1500) { remember(key, token); handoff(c, '买家消息较长，需人工核实完整内容。'); await persist(); return }
    if (thread.itemId && c.assignedItemId && thread.itemId !== c.assignedItemId) { remember(key, token); handoff(c, '网页商品与手动绑定商品不一致，请重新核对。'); await persist(); return }
    const product = config.products.find(p => p.itemId === (thread.itemId ?? c.assignedItemId) && p.enabled)
    if (!product) { remember(key, token); handoff(c, '未能对应到已开启托管的商品，请核对会话商品和商品规则。'); await persist(); return }
    const capturedRevision = revision
    const controller = new AbortController(), cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true }); operation = { key, controller }
    try {
      const decision = storeDecisionSchema.parse(await options.decide(product, thread, controller.signal))
      if (controller.signal.aborted || c.mode !== 'auto' || capturedRevision !== revision) return
      const violation = replyViolation(product, thread, decision)
      if (decision.action === 'handoff' || violation) {
        remember(key, token); handoff(c, violation ?? (decision.action === 'handoff' ? decision.reason : '请核实回复。')); await persist(); return
      }
      const latest = await current.read(key)
      if (latest.signature !== thread.signature || latest.itemId !== thread.itemId) return
      controller.signal.throwIfAborted()
      // Persist intent before submitting a write. Restart or unknown result cannot replay this message.
      remember(key, token)
      const attempt: StoreRecord = { id: randomUUID(), at: at(), action: 'reply', status: 'uncertain', conversationKey: key, customer: c.name, itemId: c.itemId, text: decision.text, basis: decision.basis }
      records.unshift(attempt); records = records.slice(0, 500); await persist()
      if (controller.signal.aborted || c.mode !== 'auto' || capturedRevision !== revision) { attempt.status = 'skipped'; await persist(); return }
      const result = await current.send(thread, decision.text, controller.signal)
      attempt.status = result === 'confirmed' ? 'confirmed' : result === 'changed' ? 'skipped' : 'uncertain'
      if (result === 'confirmed') { c.messages = (await current.read(key)).messages; c.unread = false }
      else handoff(c, current.sendIssue?.() ?? (result === 'changed' ? '发送前会话、消息或连接发生变化，已取消自动回复。' : '发送结果无法确认，请先核对浏览器；系统不会自动重发。'))
      await persist()
    } catch (e) {
      if (e instanceof StorePlatformError && e.code !== 'changed') throw e
      if (!controller.signal.aborted) { remember(key, token); handoff(c, e instanceof Error ? e.message.slice(0, 500) : '接待失败，请人工处理。'); await persist() }
    } finally { signal.removeEventListener('abort', cancel); if (operation?.controller === controller) operation = undefined }
  }
  async function loop(signal: AbortSignal) {
    try {
      await adapter.session(signal, async current => {
        session = current
        while (!signal.aborted) {
          await exclusive(async () => {
            signal.throwIfAborted()
            await checkCooldown()
            const snapshot = await current.scan(); diagnostic = snapshot.diagnostic; ensureAccount(snapshot.account)
            state = 'running'; message = '正在自动接待。仅按已保存的商品规则回复文字咨询。'; lastCheckedAt = at()
            for (const row of snapshot.conversations) {
              const c = conversations.find(c => c.key === row.key)
              if (c) c.unread = row.unread
              const knownLast = c?.messages.filter(m => m.systemKind !== 'notice').at(-1)
              const watchesDelivery = c?.mode === 'auto' && config.products.some(p => p.enabled && p.deliveryText && p.itemId === (c.itemId ?? c.assignedItemId))
              if (row.unread || row.active || watchesDelivery || (knownLast?.direction === 'buyer' && !handled[row.key]?.includes(knownLast.key))) {
                try { await processThread(current, row.key, signal) }
                catch (e) {
                  if (!(e instanceof StorePlatformError) || e.code !== 'changed') throw e
                  let failed = conversations.find(c => c.key === row.key)
                  if (!failed) { failed = { key: row.key, name: row.name, unread: row.unread, messages: [], mode: 'auto', updatedAt: at() }; conversations.unshift(failed); conversations = conversations.slice(0, 100) }
                  handoff(failed, e.message); await persist()
                }
                signal.throwIfAborted()
              }
            }
            await persist()
          })
          const timeout = options.intervalMs ?? config.intervalSeconds * 1000
          if (current.waitForChange) await current.waitForChange(signal, timeout)
          else await delay(timeout, undefined, { signal })
        }
      })
    } catch (e) {
      if (!signal.aborted) {
        if (e instanceof StorePlatformError) diagnostic = e.diagnostic ?? diagnostic
        state = 'blocked'; message = e instanceof Error ? e.message.slice(0, 500) : '托管执行中断，请检查浏览器。'
        if (e instanceof StorePlatformError && e.code === 'rate_limited' && (!retryAfter || Date.parse(retryAfter) <= now())) retryAfter = new Date(now() + 3600_000).toISOString()
        record({ action: 'error', status: 'done', text: message }); await persist().catch(() => undefined)
      }
    } finally { session = undefined; if (signal.aborted) { state = 'stopped'; message = '托管已暂停，不再发送新回复。' } }
  }
  async function identifySeller() {
    if (!isolated || !adapter.identify) throw new Error('当前连接器不支持切换卖家。')
    const identity = await adapter.identify(AbortSignal.timeout(30_000))
    if (!/^\d{1,30}$/.test(identity.account)) throw new Error('未能识别有效卖家账号，请完成浏览器登录后重试。')
    if (identity.account === account) { accountName = identity.name ?? accountName; sellerCandidate = undefined }
    else sellerCandidate = { ...identity, hasSavedData: !!(await readSeller(identity.account)) }
    return identity
  }
  function importSnapshot(s: import('./store-platform.mjs').StoreSnapshot) {
    ensureAccount(s.account)
    for (const row of s.conversations) {
      const existing = conversations.find(c => c.key === row.key)
      const thread = s.threads?.find(t => t.key === row.key)
      const messages = thread?.messages ?? (s.activeKey === row.key ? s.messages : existing?.messages ?? [])
      const item = thread?.itemId ?? (s.activeKey === row.key ? s.itemId : undefined)
      const updatedAt = messages.map(m => m.time).filter((t): t is string => !!t && Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? new Date(0).toISOString()
      if (existing) Object.assign(existing, { name: row.name, messages, unread: row.unread, updatedAt, ...(item ? { itemId: item } : {}) })
      else conversations.push({ key: row.key, name: row.name, messages, unread: row.unread, updatedAt, mode: 'auto', ...(item ? { itemId: item } : {}) })
    }
    conversations.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    conversations = conversations.slice(0, 100)
  }
  async function execute(input: StoreCommand, expectedGeneration = generation) {
    await load()
    if (disposed) throw new Error('应用正在关闭。')
    switch (input.method) {
      case 'status': return status()
      case 'openBrowser': await adapter.open(); return status()
      case 'detectSeller': {
        await run?.done
        await identifySeller()
        state = sellerCandidate ? 'blocked' : 'stopped'
        message = sellerCandidate ? '检测到其他卖家账号。确认切换后使用该卖家的独立资料，原账号资料会保留。' : '浏览器当前登录的卖家与托管账号一致。'
        await persist(); return status()
      }
      case 'switchSeller': {
        await run?.done
        if (expectedGeneration !== generation) return status()
        if (!sellerCandidate || sellerCandidate.account !== input.account) throw new Error('请先识别浏览器当前卖家，再确认切换。')
        const identity = await identifySeller()
        if (identity.account !== input.account) throw new Error('浏览器账号已变化，请重新识别并确认，未切换账号。')
        const target = await readSeller(input.account)
        if (target && input.config) throw new Error('该卖家已有独立规则，不能用其他账号的规则覆盖。')
        if (!adapter.inspect) throw new Error('当前连接器不支持只读检查。')
        const snapshot = await adapter.inspect(AbortSignal.timeout(45_000))
        if (snapshot.account !== input.account || snapshot.gate !== 'ok') throw new Error('新卖家的连接检查未通过，原账号资料已保留，请检查浏览器后重试。')
        if (expectedGeneration !== generation) return status()
        await persist()
        if (expectedGeneration !== generation) return status()
        const previous = structuredClone(saved())
        applySaved(target ?? { version: 1, account: input.account, config: input.config ? { ...input.config, products: input.config.products.map(p => ({ ...p, enabled: false })) } : { products: [], intervalSeconds: 15 }, conversations: [], records: [], handled: {}, deliveryOrderIds: [] })
        accountName = identity.name ?? accountName
        diagnostic = snapshot.diagnostic; lastCheckedAt = at(); revision++
        importSnapshot(snapshot)
        state = 'stopped'
        message = target ? '已恢复此卖家的独立资料，连接检查通过。托管保持暂停，请核对规则后开启。' : input.config ? '已切换卖家并复制商品规则，复制的商品默认关闭。请核对商品 ID 并保存后开启托管。' : '已切换卖家，连接检查通过。请为此卖家添加商品规则，再开启托管。'
        try { await persist() } catch (error) { applySaved(previous); state = 'blocked'; message = '切换资料保存失败，已停止托管。请保留资料并检查磁盘。'; throw error }
        sellerCandidate = undefined
        return status()
      }
      case 'inspect': {
        await run?.done
        if (isolated && adapter.identify) {
          await identifySeller()
          if (sellerCandidate && account) {
            state = 'blocked'; message = '浏览器已登录其他卖家。请确认切换，当前列表仍是原卖家的记录。'
            await persist(); return status()
          }
        }
        await checkCooldown()
        if (!adapter.inspect) throw new Error('平台暂不支持只读检查。')
        const s = await adapter.inspect(AbortSignal.timeout(45_000))
        diagnostic = s.diagnostic; lastCheckedAt = at()
        if (s.gate !== 'ok') {
          state = 'blocked'; message = s.diagnostic?.checks.filter(c => !c.ok).map(c => c.detail).join('；') || '消息页需要登录、验证或等待加载。'
          if (conversations.length) message += ' 本次未更新会话，列表保留上次检查结果。'
          if (s.gate === 'rate_limited') retryAfter = new Date(now() + 3600_000).toISOString()
          await persist(); return status()
        }
        importSnapshot(s)
        sellerCandidate = undefined
        state = 'stopped'; message = '只读检查完成，未调用 AI、未发送消息。'; await persist(); return status()
      }
      case 'save':
        config = storeConfigSchema.parse(input.config); revision++; operation?.controller.abort()
        record({ action: 'rules', status: 'done', text: '已保存 ' + config.products.length + ' 件商品的托管规则。' }); await persist(); return status()
      case 'start': {
        if (expectedGeneration !== generation) return status()
        if (run && ['starting', 'running'].includes(state)) return status()
        if (retryAfter && Date.parse(retryAfter) > now()) throw new Error('闲鱼仍在限流冷却期，请在 ' + retryAfter + ' 之后重试。')
        if (!config.products.some(p => p.enabled)) throw new Error('请先保存至少一件已开启托管的商品。')
        await checkCooldown()
        await run?.done
        if (isolated && adapter.identify) {
          await identifySeller()
          if (sellerCandidate && account) { state = 'blocked'; message = '浏览器已登录其他卖家，请确认切换后再开启托管。'; await persist(); return status() }
        }
        if (disposed || expectedGeneration !== generation) return status()
        state = 'starting'; message = '正在连接平台并核对账号，尚未开始回复。'
        record({ action: 'start', status: 'done', text: '店主开启托管。' }); await persist()
        if (disposed || expectedGeneration !== generation) { state = 'stopped'; message = '托管已暂停。'; return status() }
        const controller = new AbortController()
        run = { controller, done: loop(controller.signal) }
        return status()
      }
      case 'stop':
        run?.controller.abort(); operation?.controller.abort(); await run?.done
        state = 'stopped'; message = '托管已暂停，不再发送新回复。'
        record({ action: 'pause', status: 'done', text: '店主暂停托管。' }); await persist(); return status()
      case 'takeover': {
        const c = conversations.find(c => c.key === input.key)
        if (!c) throw new Error('会话不存在，请刷新接待记录。')
        if (!input.human && records.some(r => r.conversationKey === c.key && r.status === 'uncertain')) throw new Error('此会话有发送结果待核实。请在浏览器处理，首版保留人工接待。')
        if (operation?.key === c.key) operation.controller.abort()
        c.mode = input.human ? 'human' : 'auto'; c.reason = input.human ? '店主已接手。' : undefined
        record({ action: 'handoff', status: 'done', conversationKey: c.key, customer: c.name, text: input.human ? '店主接手会话。' : '店主将会话交回 AI，下一条新消息起恢复自动接待。' })
        const latest = c.messages.at(-1); if (latest) remember(c.key, latest.key)
        await persist(); return status()
      }
      case 'bindProduct': {
        const c = conversations.find(c => c.key === input.key)
        const product = config.products.find(p => p.itemId === input.itemId && p.enabled)
        if (!c || !product) throw new Error('请选择已开启托管的商品。')
        if (c.itemId && c.itemId !== product.itemId) throw new Error('所选商品与网页识别到的商品不一致。')
        if (records.some(r => r.conversationKey === c.key && r.status === 'uncertain')) throw new Error('有发送结果待核实，请在浏览器处理。')
        if (operation?.key === c.key) operation.controller.abort()
        c.assignedItemId = product.itemId; c.mode = 'auto'; c.reason = undefined
        // Explicit user request to bind and resume may process the last unattempted buyer message.
        const latest = c.messages.at(-1)
        if (latest && !records.some(r => r.conversationKey === c.key && r.action === 'reply')) handled[c.key] = (handled[c.key] ?? []).filter(k => k !== latest.key)
        record({ action: 'rules', status: 'done', conversationKey: c.key, customer: c.name, itemId: product.itemId, text: '店主确认关联商品：' + product.title })
        await persist(); return status()
      }
      case 'send':
        return exclusive(async () => {
          const c = conversations.find(c => c.key === input.key), current = session
          if (!c || c.mode !== 'human') throw new Error('请先接手该会话。')
          if (!current || state !== 'running') throw new Error('平台消息连接未在值守，请重新开启托管或到平台人工回复。')
          if (records.some(r => r.conversationKey === c.key && r.status === 'uncertain')) throw new Error('有发送结果待核实，请到浏览器确认，避免重复发送。')
          ensureAccount((await current.scan()).account)
          const thread = await current.read(c.key)
          const attempt: StoreRecord = { id: randomUUID(), at: at(), action: 'reply', status: 'uncertain', conversationKey: c.key, customer: c.name, itemId: thread.itemId, text: input.text, basis: '店主手动回复' }
          records.unshift(attempt); records = records.slice(0, 500); await persist()
          const result = await current.send(thread, input.text, run!.controller.signal)
          attempt.status = result === 'confirmed' ? 'confirmed' : result === 'changed' ? 'skipped' : 'uncertain'
          if (result === 'confirmed') c.messages = (await current.read(c.key)).messages
          else c.reason = result === 'changed' ? '会话或连接已变化，回复未发送。' : '发送结果待核实，请在浏览器确认。'
          await persist(); return status()
        })
    }
  }
  return {
    async cooldown() { await load(); return retryAfter },
    command(value: unknown) {
      const input = storeCommandSchema.parse(value)
      // Stop/takeover interrupt model work immediately, before waiting on disk/other commands.
      if (['stop', 'inspect', 'detectSeller', 'switchSeller'].includes(input.method)) { generation++; run?.controller.abort(); operation?.controller.abort() }
      if (input.method === 'takeover' && input.human && operation?.key === input.key) operation.controller.abort()
      const capturedGeneration = generation
      const next = commands.then(() => execute(input, capturedGeneration)); commands = next.catch(() => undefined); return next
    },
    async dispose() { disposed = true; run?.controller.abort(); operation?.controller.abort(); await run?.done; await commands; await writes.catch(() => undefined) },
  }
}
