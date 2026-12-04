import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright-core'
import type { ResearchBrowserRuntime } from './research-playwright.mjs'
import { StorePlatformError, type StorePlatformAdapter, type StorePlatformSession, type StoreSnapshot } from './store-platform.mjs'
import type { StoreDiagnostic, StoreMessage, StoreThread } from './store-contract.js'
import { contentText, decodeSync, itemFromLink, mtopSign, numericId, object, orderFromLink, parseIncoming, parsePaidOrder, textRequest, xianyuIm, type JsonObject } from './xianyu-store-protocol.mjs'
import { ImRequestError, XianyuSocket, safeConnectionCode } from './xianyu-store-socket.mjs'

type ThreadState = { key: string; name: string; peerId: string; itemId?: string; orderId?: string; unread: boolean; messages: StoreMessage[]; times: Map<string, number> }
const IM_PAGE = 'https://www.goofish.com/im'
const signature = (t: ThreadState) => createHash('sha256').update(JSON.stringify([t.key, t.peerId, t.itemId, t.orderId, t.messages])).digest('hex')

/** Dedicated login profile. HTTP credentials stay in Playwright's cookie jar, never in IPC/state/logs. */
export function createXianyuWebSocketAdapter(runtime: ResearchBrowserRuntime, options: { socketUrl?: string; requestTimeoutMs?: number } = {}): StorePlatformAdapter {
  let live: Page | undefined, connected = false
  async function withSession<T>(signal: AbortSignal, task: (session: StorePlatformSession) => Promise<T>): Promise<T> {
    return runtime.withPage(signal, async page => {
      live = page
      let socket: XianyuSocket | undefined, failure: Error | undefined, revision = 0, observed = -1, self = '', syncRequired = false
      const threads = new Map<string, ThreadState>(), waiters = new Set<() => void>()
      const checks: StoreDiagnostic['checks'] = []
      const diagnostic = (): StoreDiagnostic => ({ at: new Date().toISOString(), checks: structuredClone(checks), skipped: 0, rejected: 0, messageCount: [...threads.values()].reduce((n, t) => n + t.messages.length, 0) })
      async function stage<T>(label: string, operation: () => Promise<T>): Promise<T> {
        try {
          signal.throwIfAborted()
          const value = await operation()
          checks.push({ label, ok: true, detail: '完成' }); return value
        } catch (error) {
          signal.throwIfAborted()
          const detail = error instanceof StorePlatformError || error instanceof ImRequestError ? error.message
            : label === '建立 WebSocket 连接' && error instanceof Error && /^WebSocket /.test(error.message) ? error.message
            : object(error).name === 'TimeoutError' ? '请求超时' : '请求失败（' + safeConnectionCode(error) + '）'
          checks.push({ label, ok: false, detail })
          throw new StorePlatformError(error instanceof StorePlatformError ? error.code : 'structure', '闲鱼接入失败：' + label + '；' + detail, diagnostic())
        }
      }
      const echoes = new Set<(incoming: ReturnType<typeof parseIncoming>) => void>()
      const wake = () => { revision++; for (const notify of [...waiters]) notify() }
      const stop = () => { socket?.close(); wake() }
      signal.addEventListener('abort', stop, { once: true })
      function put(t: ThreadState, message: StoreMessage, at: number) {
        if (t.messages.some(m => m.key === message.key)) return
        t.times.set(message.key, at); t.messages.push(message)
        t.messages.sort((a, b) => (t.times.get(a.key) ?? 0) - (t.times.get(b.key) ?? 0))
        t.messages = t.messages.slice(-40)
        for (const key of t.times.keys()) if (!t.messages.some(m => m.key === key)) t.times.delete(key)
      }
      const push = (packet: JsonObject) => {
        try {
          // A too-long notification has no message package. The server asks us
          // to refresh/ack the sync cursor, both at login and during a session.
          if ([1, 2].includes(packet.body?.syncExtraType?.type)) {
            syncRequired = true; wake(); return
          }
          const entries = packet.body?.syncPushPackage?.data
          if (!Array.isArray(entries)) throw new Error('闲鱼推送结构变化，请人工检查。')
          for (const entry of entries) for (const raw of decodeSync(entry.data)) {
            const incoming = parseIncoming(raw, self)
            // Sync also carries non-chat status updates.
            if (!incoming) continue
            let t = threads.get(incoming.cid)
            if (!t) {
              if (incoming.sender === self) continue // Recipient must be established before any send.
              if (threads.size >= 100) { failure = new Error('会话数量达到本机上限，请暂停并处理。'); wake(); return }
              t = { key: incoming.cid, name: (incoming.name ?? incoming.sender).slice(0, 100), peerId: incoming.sender, messages: [], unread: false, times: new Map() }; threads.set(t.key, t)
            }
            if (incoming.sender !== self && incoming.sender !== t.peerId) continue
            if (incoming.itemId && t.itemId && incoming.itemId !== t.itemId) {
              // A conversation can switch products: invalidate the reply signature immediately.
              t.itemId = incoming.itemId; t.orderId = undefined
            } else if (incoming.itemId) t.itemId = incoming.itemId
            if (incoming.orderId) t.orderId = incoming.orderId
            if (incoming.sender !== self && incoming.name) t.name = incoming.name.slice(0, 100)
            const known = t.messages.some(m => m.key === incoming.message.key)
            put(t, incoming.message, incoming.at)
            if (!known && incoming.sender === self) for (const confirm of echoes) confirm(incoming)
            if (!known && incoming.sender !== self) t.unread = true
          }
          wake()
        } catch { failure = new Error('闲鱼消息解码失败，已停止自动发送，请检查适配器。'); wake() }
      }
      async function identity() {
        const cookies = await page.context().cookies('https://www.goofish.com')
        const id = numericId(cookies.find(c => c.name === 'unb')?.value)
        if (!id) throw new StorePlatformError('login', '请在托管专用浏览器扫码登录闲鱼，再重新开启托管。')
        if (self && self !== id) throw new StorePlatformError('login', '托管账号发生变化，已停止发送。')
        self = id
        return cookies
      }
      async function api(name: string, data: JsonObject): Promise<JsonObject> {
        // Only read/session APIs are allowed. No arbitrary API execution from model or IPC.
        if (!['mtop.taobao.idlemessage.pc.login.token', 'mtop.idle.web.trade.order.detail'].includes(name)) throw new Error('不支持的托管接口。')
        for (let attempt = 0; attempt < 2; attempt++) {
          signal.throwIfAborted()
          const cookies = await identity(), token = cookies.find(c => c.name === '_m_h5_tk')?.value ?? ''
          const serialized = JSON.stringify(data), time = String(Date.now())
          const params = new URLSearchParams({ jsv: '2.7.2', appKey: '34839810', t: time, sign: mtopSign(token, time, serialized), v: '1.0', type: 'originaljson', dataType: 'json', accountSite: 'xianyu', api: name, sessionOption: 'AutoLoginOnly' })
          const response = await page.context().request.post('https://h5api.m.goofish.com/h5/' + name + '/1.0/?' + params, {
            form: { data: serialized }, headers: { origin: 'https://www.goofish.com', referer: IM_PAGE }, timeout: 15_000, maxRedirects: 0,
          })
          let result: JsonObject
          try { result = object(await response.json()) } catch { throw new StorePlatformError('structure', '闲鱼接口返回内容无法识别。') } finally { await response.dispose() }
          signal.throwIfAborted()
          const ret = Array.isArray(result.ret) ? result.ret.map(String).join(' ') : ''
          const knownCode = ['FAIL_SYS_TOKEN_EXOIRED', 'FAIL_SYS_TOKEN_EXPIRED', 'FAIL_SYS_TOKEN_EMPTY', 'FAIL_SYS_SESSION_EXPIRED', 'FAIL_SYS_USER_VALIDATE', 'FAIL_SYS_USER_CHECK', 'FAIL_SYS_ILLEGAL_ACCESS', 'FAIL_SYS_PARAM_MISSING', 'FAIL_SYS_TRAFFIC_LIMIT', 'FAIL_SYS_SERVICE_FAULT'].find(code => ret.includes(code))
          const suffix = knownCode ? '（' + knownCode + '）' : ''
          if (/SUCCESS::/.test(ret)) return object(result.data)
          if (/TOKEN_EXOIRED|TOKEN_EXPIRED|TOKEN_EMPTY/.test(ret) && attempt === 0) continue // Read-only/session request only.
          if (/RGV|CAPTCHA|USER_VALIDATE|USER_CHECK/.test(ret)) throw new StorePlatformError('verification', '闲鱼要求安全验证' + suffix + '，请在托管浏览器完成后重启托管。')
          if (/LIMIT|FREQUENT|FLOW/.test(ret)) throw new StorePlatformError('rate_limited', '闲鱼限制请求频率' + suffix + '，托管已暂停。')
          if (/TOKEN|SESSION|LOGIN/.test(ret)) throw new StorePlatformError('login', '闲鱼登录或消息凭据失效' + suffix + '，请在托管浏览器重新登录。')
          throw new StorePlatformError('structure', '闲鱼接口未成功返回' + suffix + '，需要核对接口参数或平台返回结构。')
        }
        throw new StorePlatformError('login', '闲鱼登录状态无法更新。')
      }
      async function syncList() {
        // Match the web SDK's initial cursor, then use the server's nextCursor.
        let cursor = Number.MAX_SAFE_INTEGER
        for (let i = 0; i < 5; i++) {
          // Pace pagination; a read rejected with 400 may be retried once at
          // the same cursor. Authentication and message writes never use this.
          if (i > 0) await delay(250, undefined, { signal })
          let response: JsonObject
          try { response = await socket!.request(xianyuIm.list, [cursor, 20], signal) }
          catch (error) {
            if (!(error instanceof ImRequestError) || error.responseCode !== 400) throw error
            await delay(750, undefined, { signal })
            response = await socket!.request(xianyuIm.list, [cursor, 20], signal)
          }
          const body = object(response.body)
          if (!Array.isArray(body.userConvs)) throw new StorePlatformError('structure', '闲鱼会话接口结构变化，已停止托管。')
          for (const row of body.userConvs) {
            const u = object(row.singleChatUserConversation), c = object(u.singleChatConversation), cid = c.cid
            if (row.type !== 1 || typeof cid !== 'string' || !/^[\w.-]{1,100}@goofish$/.test(cid)) continue
            const participants = [numericId(c.pairFirst), numericId(c.pairSecond)]
            if (!participants.includes(self)) continue
            const peer = participants.find(id => id && id !== self)
            if (!peer || (!threads.has(cid) && threads.size >= 100)) continue
            const ext = object(c.extension)
            let t = threads.get(cid)
            if (!t) { t = { key: cid, peerId: peer, name: peer, messages: [], unread: false, times: new Map() }; threads.set(cid, t) }
            if (t.peerId !== peer) throw new StorePlatformError('structure', '闲鱼会话参与人不一致，已停止托管。')
            t.itemId = numericId(ext.itemId) ?? t.itemId
            t.orderId = numericId(ext.orderId) ?? t.orderId
            t.unread ||= Number(u.redPoint) > 0
            const m = object(u.lastMessage?.message), detail = object(m.extension), sender = numericId(m.sender?.uid), id = String(m.messageId ?? '')
            if (sender !== self && sender !== peer) continue
            const at = Number(m.createAt)
            if (!id || !/^[\w@.-]{1,120}$/.test(id) || !Number.isFinite(at)) continue
            if (sender === peer && typeof detail.reminderTitle === 'string') t.name = detail.reminderTitle.slice(0, 100)
            t.itemId = itemFromLink(detail.reminderUrl) ?? t.itemId
            t.orderId = orderFromLink(detail.reminderUrl) ?? t.orderId
            const text = contentText(m.content)
            put(t, { key: 'im-' + id, direction: sender === self ? 'seller' : text !== undefined ? 'buyer' : 'system', text: (text ?? String(detail.reminderContent ?? '[卡片或其他消息，请人工查看]')).slice(0, 4000), time: new Date(at).toISOString() }, at)
          }
          const next = Number(body.nextCursor)
          if (!body.hasMore || !Number.isFinite(next) || next >= cursor) break
          cursor = next
        }
      }
      let authenticatedAt = 0
      async function syncStatus() {
        syncRequired = false
        const sync = await stage('读取同步状态 /getState', () => socket!.request('/r/SyncStatus/getState', [{ topic: 'sync' }], signal))
        await stage('确认同步状态 /ackDiff', () => socket!.request('/r/SyncStatus/ackDiff', [sync.body], signal))
      }
      async function connect() {
        socket?.close(); connected = false
        checks.length = 0
        await stage('核对卖家账号', identity)
        const deviceId = createHash('sha256').update('dianzhi-xianyu-' + self).digest('hex')
        const token = await stage('获取消息登录凭据', async () => {
          const value = await api('mtop.taobao.idlemessage.pc.login.token', { appKey: xianyuIm.appKey, deviceId })
          if (typeof value.accessToken !== 'string' || !value.accessToken) throw new StorePlatformError('login', '接口未返回有效的消息登录凭据。')
          return value
        })
        const next = new XianyuSocket(push, () => { if (socket === next) { connected = false; wake() } }, options.requestTimeoutMs)
        socket = next
        await stage('建立 WebSocket 连接', () => socket!.connect(signal, options.socketUrl))
        await stage('注册消息认证 /reg', async () => socket!.request('/reg', undefined, signal, { 'cache-header': 'app-key token ua wv', 'app-key': xianyuIm.appKey, token: token.accessToken,
          ua: await page.evaluate(() => navigator.userAgent) + ' DingTalk(2.2.0) IMPaaS DingWeb/2.2.0', dt: 'j', wv: 'im:3,au:3,sy:6', sync: '0,0;0;0;', did: deviceId }))
        await syncStatus()
        await stage('拉取会话列表', syncList)
        socket.startHeartbeat(signal); authenticatedAt = Date.now(); connected = true; wake()
      }
      let issue: string | undefined
      const read = (key: string): StoreThread => {
        const t = threads.get(key)
        if (!t) throw new StorePlatformError('changed', '会话已失效，请重新检查连接。')
        return structuredClone({ key, name: t.name, account: self, itemId: t.itemId, peerId: t.peerId, orderId: t.orderId, messages: t.messages, signature: signature(t) })
      }
      const session: StorePlatformSession = {
        async scan() {
          if (failure) throw failure
          if (!socket?.connected() || Date.now() - authenticatedAt > 30 * 60_000) {
            await connect()
          } else {
            await identity()
            if (syncRequired) { await syncStatus(); await stage('拉取会话列表', syncList) }
          }
          if (failure) throw failure
          observed = revision
          return { gate: 'ok', account: self, conversations: [...threads.values()].map(t => ({ key: t.key, name: t.name, unread: t.unread, active: false })), threads: [...threads.keys()].map(read), messages: [], draft: '', signature: '', diagnostic: diagnostic() }
        },
        async read(key) { if (failure) throw failure; return read(key) },
        async send(thread, text, operationSignal) {
          issue = undefined
          const guard = () => {
            operationSignal.throwIfAborted()
            const current = read(thread.key)
            if (failure || !connected || current.account !== thread.account || current.signature !== thread.signature || current.peerId !== thread.peerId || current.itemId !== thread.itemId) throw new StorePlatformError('changed', '会话或连接已变化，未发送回复。')
          }
          try { await identity(); guard() } catch { issue = '账号、会话或连接已变化，未发送回复。'; return 'changed' }
          const requestController = new AbortController()
          const abortRequest = () => requestController.abort()
          operationSignal.addEventListener('abort', abortRequest, { once: true })
          let confirmEcho: ((incoming: ReturnType<typeof parseIncoming>) => void) | undefined
          const started = Date.now()
          try {
            const echoed = new Promise<JsonObject>(resolve => {
              confirmEcho = incoming => {
                if (incoming && incoming.cid === thread.key && incoming.sender === self && incoming.message.text === text && incoming.at >= started - 1000) resolve({ code: 200, headers: {}, body: { messageId: incoming.message.key.slice(3) } })
              }
              echoes.add(confirmEcho)
            })
            const request = socket!.request(xianyuIm.send, textRequest(thread.key, thread.peerId!, self, text), requestController.signal, {}, guard)
              .then(response => {
                const b = object(response.body)
                if (b.success === false || b.errorCode || b.reason || b.code && !['200', '0'].includes(String(b.code))) throw new ImRequestError('rejected', '闲鱼服务器拒绝发送，请核实账号状态。')
                return b.messageId || b.mid || b.success === true ? response : echoed
              })
            const deadline = delay(options.requestTimeoutMs ?? 12_000, undefined, { signal: requestController.signal }).then(() => { throw new ImRequestError('uncertain', '消息发送结果待核实，系统不会自动重发。') })
            const response = await Promise.race([request, echoed, deadline])
            const body = object(response.body)
            // Require explicit server acceptance, never equate socket.send() with success.
            if (body.success === false || body.errorCode || body.code && !['200', '0'].includes(String(body.code))) { issue = '闲鱼拒绝发送，请在浏览器核实账号状态。'; return 'changed' }
            if (!body.messageId && !body.mid && body.success !== true) { issue = '闲鱼未返回可确认的发送结果，请人工核实。'; return 'uncertain' }
            const t = threads.get(thread.key)!, at = Date.now()
            put(t, { key: 'im-' + String(body.messageId ?? body.mid ?? response.headers.mid), direction: 'seller', text, delivery: 'confirmed', time: new Date(at).toISOString() }, at)
            t.unread = false; wake(); return 'confirmed'
          } catch (e) {
            issue = e instanceof ImRequestError ? e.message : '消息执行中断，请人工核实。'
            return e instanceof StorePlatformError || e instanceof ImRequestError && e.outcome === 'rejected' ? 'changed' : 'uncertain'
          } finally {
            if (confirmEcho) echoes.delete(confirmEcho)
            operationSignal.removeEventListener('abort', abortRequest); requestController.abort()
          }
        },
        async show() { await page.bringToFront() },
        async payment(thread, itemId) {
          if (!thread.orderId || !thread.peerId) return null
          const data = await api('mtop.idle.web.trade.order.detail', { tid: thread.orderId })
          const paid = parsePaidOrder(data, { orderId: thread.orderId, itemId, buyerId: thread.peerId, sellerId: self })
          if (!paid) issue = '订单接口未提供完整、可核验的付款资料，请人工处理。'
          return paid
        },
        sendIssue: () => issue,
        async waitForChange(waitSignal, timeoutMs) {
          if (observed !== revision || !connected || failure || syncRequired) return
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => { clearTimeout(timer); waiters.delete(done); waitSignal.removeEventListener('abort', abort) }
            const done = () => { cleanup(); resolve() }, abort = () => { cleanup(); reject(waitSignal.reason) }
            const timer = setTimeout(done, timeoutMs)
            waiters.add(done); waitSignal.addEventListener('abort', abort, { once: true }); if (waitSignal.aborted) abort()
          })
        },
      }
      try {
        await stage('打开闲鱼消息页', () => page.goto(IM_PAGE, { waitUntil: 'domcontentloaded' }))
        return await task(session)
      } finally { signal.removeEventListener('abort', stop); connected = false; socket?.close(); wake(); if (live === page) live = undefined }
    })
  }
  return {
    platform: 'xianyu', transport: 'websocket', connected: () => connected,
    async identify(signal) {
      return runtime.withPage(signal, async page => {
        await page.goto(IM_PAGE, { waitUntil: 'domcontentloaded' })
        const cookies = await page.context().cookies('https://www.goofish.com')
        const account = numericId(cookies.find(c => c.name === 'unb')?.value)
        if (!account) throw new StorePlatformError('login', '请先在专用浏览器登录卖家账号。')
        const name = await page.locator('[class*="user-order-container--"] [class*="nick--"]').first().innerText({ timeout: 3000 }).catch(() => '')
        // Verify the cookie again after reading the display name, so a login
        // transition cannot silently select an earlier account.
        const current = numericId((await page.context().cookies('https://www.goofish.com')).find(c => c.name === 'unb')?.value)
        if (current !== account) throw new StorePlatformError('login', '登录账号正在变化，请完成登录后重新识别。')
        return { account, ...(name.trim() ? { name: name.trim().slice(0, 100) } : {}) }
      })
    },
    async open() { if (live && !live.isClosed()) await live.bringToFront(); else await runtime.openLogin(IM_PAGE) },
    async inspect(signal): Promise<StoreSnapshot> {
      try { return await withSession(signal, session => session.scan()) }
      catch (error) {
        if (!(error instanceof StorePlatformError) || !error.diagnostic) throw error
        return { gate: error.code === 'changed' ? 'structure' : error.code, account: '', conversations: [], messages: [], draft: '', signature: '', diagnostic: error.diagnostic }
      }
    },
    async session(signal, task) { await withSession(signal, task) },
  }
}
