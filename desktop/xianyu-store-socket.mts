import { randomInt } from 'node:crypto'
import WebSocket from 'ws'
import { object, type JsonObject, xianyuIm } from './xianyu-store-protocol.mjs'

export class ImRequestError extends Error {
  constructor(public outcome: 'rejected' | 'uncertain', message: string, public responseCode?: number) { super(message) }
}
/** Only known machine codes are exposed; never server text, headers or packets. */
export function safeConnectionCode(error: unknown): string {
  const code = object(error).code
  return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(code) ? code : 'CONNECTION_ERROR'
}
function responseCode(value: unknown): string {
  return typeof value === 'number' && Number.isInteger(value) || typeof value === 'string' && /^\d{3}$/.test(value) ? String(value) : 'UNKNOWN'
}
function rejectionReason(packet: JsonObject): string {
  const body = object(packet.body)
  const value = body.reason ?? body.errorCode ?? packet.headers?.reason
  const known = ['CSI_FORBID', 'TOKEN_EXPIRED', 'TOKEN_INVALID', 'INVALID_TOKEN', 'UNAUTHORIZED', 'FORBIDDEN', 'PARAM_ERROR']
  return known.includes(value) ? '；原因码 ' + value : ''
}
/** Correlates server responses, bounds memory and never retries a write. */
export class XianyuSocket {
  private requestId = BigInt(Date.now()) * 1_000_000n + BigInt(randomInt(1_000_000))
  private socket?: WebSocket
  private pending = new Map<string, { resolve: (value: JsonObject) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; cleanup: () => void }>()
  private heartbeat?: NodeJS.Timeout
  private fault?: Error
  constructor(private onPush: (packet: JsonObject) => void, private onDisconnect: () => void, private timeoutMs = 12_000) {}
  connected() { return this.socket?.readyState === WebSocket.OPEN && !this.fault }
  async connect(signal: AbortSignal, url: string = xianyuIm.url) {
    signal.throwIfAborted()
    this.fault = undefined
    const socket = this.socket = new WebSocket(url, { origin: 'https://www.goofish.com', maxPayload: 2_000_000, handshakeTimeout: this.timeoutMs })
    socket.on('error', error => { this.fault = new Error('WebSocket 连接异常（' + safeConnectionCode(error) + '）。') })
    socket.on('close', code => {
      if (this.socket !== socket) return
      this.fault ??= new Error('WebSocket 已断开（关闭码 ' + code + '）。')
      clearInterval(this.heartbeat)
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.cleanup(); p.reject(new ImRequestError('uncertain', this.fault.message)) }
      this.pending.clear(); this.onDisconnect()
    })
    socket.on('message', data => {
      try {
        const packet = object(JSON.parse(data.toString())), mid = String(packet.headers?.mid ?? '')
        // LWP appends a sequence to the request ID; correlate on the ID only.
        const requestId = mid.split(' ')[0]!
        const p = this.pending.get(requestId)
        if (p && packet.code != null) {
          this.pending.delete(requestId); clearTimeout(p.timer); p.cleanup()
          const body = object(packet.body)
          if (Number(packet.code) === 200 && body.success !== false && !body.errorCode && !body.reason) p.resolve(packet)
          else p.reject(new ImRequestError('rejected', '闲鱼服务器拒绝请求（响应码 ' + responseCode(packet.code) + '）' + rejectionReason(packet) + '。', Number(packet.code)))
        } else if (packet.lwp === '/s/sync') {
          // Acknowledge receipt; business dedupe remains the store service's responsibility.
          socket.send(JSON.stringify({ code: 200, headers: { mid, sid: packet.headers?.sid ?? '' } }))
          this.onPush(packet)
        }
      } catch {
        this.fault = new Error('闲鱼消息协议无法解析，已停止托管。')
        socket.close()
      }
    })
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { socket.off('open', open); socket.off('close', closed); socket.off('error', failed); socket.off('unexpected-response', unexpected); signal.removeEventListener('abort', abort) }
      const open = () => { cleanup(); resolve() }
      const closed = () => { cleanup(); reject(this.fault ?? new Error('WebSocket 握手未完成。')) }
      const failed = () => closed()
      const unexpected = (_request: unknown, response: import('node:http').IncomingMessage) => {
        this.fault = new Error('WebSocket 握手被拒绝（HTTP ' + responseCode(response.statusCode) + '）。')
        cleanup(); response.resume(); socket.terminate(); reject(this.fault)
      }
      const abort = () => { cleanup(); socket.terminate(); reject(signal.reason) }
      socket.once('open', open); socket.once('close', closed); socket.once('error', failed); socket.once('unexpected-response', unexpected); signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }
  request(lwp: string, body: unknown, signal: AbortSignal, headers: JsonObject = {}, beforeSend?: () => void): Promise<JsonObject> {
    signal.throwIfAborted()
    if (!this.connected()) return Promise.reject(new ImRequestError('rejected', '闲鱼消息连接不可用。'))
    // The gateway silently drops UUID mids. Its web client sends numeric IDs
    // followed by a space and sequence number, including for /reg and heartbeat.
    const mid = String(++this.requestId)
    return new Promise((resolve, reject) => {
      const cleanup = () => signal.removeEventListener('abort', abort)
      const finish = (error: Error) => { const p = this.pending.get(mid); if (!p) return; this.pending.delete(mid); clearTimeout(p.timer); cleanup(); reject(error) }
      const abort = () => finish(new ImRequestError('uncertain', '请求已取消，发送结果待核实。'))
      const timer = setTimeout(() => finish(new ImRequestError('uncertain', '等待闲鱼响应超时（' + this.timeoutMs + ' ms），结果待核实。')), this.timeoutMs)
      this.pending.set(mid, { resolve, reject, timer, cleanup }); signal.addEventListener('abort', abort, { once: true })
      try {
        signal.throwIfAborted(); beforeSend?.()
        this.socket!.send(JSON.stringify({ lwp, headers: { ...headers, mid: mid + ' 0' }, ...(body === undefined ? {} : { body }) }), error => {
          if (error) finish(new ImRequestError('uncertain', 'WebSocket 写入失败（' + safeConnectionCode(error) + '）。'))
        })
      } catch (e) { finish(e instanceof Error ? e : new Error('消息提交失败。')) }
    })
  }
  startHeartbeat(signal: AbortSignal) {
    this.heartbeat = setInterval(() => {
      void this.request('/!', undefined, signal).catch(() => { this.socket?.close() })
    }, 15_000)
  }
  close() { clearInterval(this.heartbeat); this.socket?.terminate() }
}
