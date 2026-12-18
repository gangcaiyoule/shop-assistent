import { ResearchError } from './research-runtime.mjs'
import { createXhsRuntime, type XhsRuntime, xhsStorageDirectory } from './xiaohongshu-runtime.mjs'

export type XhsSession = { id: string; runtime: XhsRuntime }
export type XhsSessionFactory = (id: string) => XhsRuntime

type Lease = { session: XhsSession; release: () => void }

type Waiter = { preferredId?: string; signal: AbortSignal; resolve: (lease: Lease) => void; reject: (error: unknown) => void }

export function createXhsSessionPool(options: {
  profile: string
  base: XhsRuntime
  maxSessions?: number
  includeBase?: boolean
  createSession?: XhsSessionFactory
}) {
  const maxSessions = Math.max(1, Math.min(options.maxSessions ?? 2, 4))
  const sessions: XhsSession[] = options.includeBase === false ? [] : [{ id: 'primary', runtime: options.base }]
  const busy = new Set<string>()
  const waiters: Waiter[] = []
  let nextId = 1
  let disposed = false

  function createSession() {
    if (sessions.length >= maxSessions || !options.createSession) return undefined
    const id = 'session-' + nextId++
    const session = { id, runtime: options.createSession(id) }
    sessions.push(session)
    return session
  }

  function available(preferredId?: string) {
    if (preferredId) return sessions.find((entry) => entry.id === preferredId && !busy.has(entry.id))
    return sessions.find((entry) => !busy.has(entry.id))
  }

  async function usable(session: XhsSession, signal: AbortSignal) {
    signal.throwIfAborted()
    const state = await session.runtime.status()
    if (!state.enabled) return false
    if (!state.connected) {
      // A copied session starts its own MCP lazily on the first call.
      return true
    }
    return true
  }

  function pump() {
    if (disposed) return
    for (let index = 0; index < waiters.length;) {
      const waiter = waiters[index]
      let session: XhsSession | undefined
      if (waiter.preferredId) {
        if (!sessions.some((entry) => entry.id === waiter.preferredId)) {
          waiters.splice(index, 1)
          waiter.reject(new ResearchError('NOT_FOUND', '小红书来源会话已失效，请重新搜索。'))
          continue
        }
        session = available(waiter.preferredId)
      } else {
        session = available() ?? createSession()
      }
      if (!session) { index++; continue }
      waiters.splice(index, 1)
      busy.add(session.id)
      usable(session, waiter.signal).then((ok) => {
        if (!ok) throw new ResearchError('NEED_SETUP', '小红书并发会话尚未完成连接或登录。')
        waiter.resolve({ session, release: () => release(session) })
      }).catch((error) => {
        busy.delete(session.id)
        waiter.reject(error)
        pump()
      })
    }
  }

  function release(session: XhsSession) {
    if (!busy.delete(session.id)) return
    pump()
  }

  function acquire(signal: AbortSignal, preferredId?: string): Promise<Lease> {
    if (disposed) return Promise.reject(new ResearchError('CANCELLED', '小红书会话池已关闭。'))
    if (signal.aborted) return Promise.reject(new ResearchError('CANCELLED', '小红书调研已停止。'))
    return new Promise<Lease>((resolve, reject) => {
      const waiter: Waiter = { preferredId, signal, resolve, reject }
      let settled = false
      const abort = () => {
        if (settled) return
        settled = true
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        reject(new ResearchError('CANCELLED', '小红书调研已停止。'))
      }
      signal.addEventListener('abort', abort, { once: true })
      const wrappedResolve = (lease: Lease) => {
        signal.removeEventListener('abort', abort)
        if (settled) { lease.release(); return }
        settled = true
        resolve(lease)
      }
      const wrappedReject = (error: unknown) => {
        signal.removeEventListener('abort', abort)
        if (settled) return
        settled = true
        reject(error)
      }
      waiter.resolve = wrappedResolve
      waiter.reject = wrappedReject
      waiters.push(waiter)
      pump()
    })
  }

  async function clearReferences() {
    await Promise.all(sessions.map(({ runtime }) => Promise.resolve(runtime.clearReferences())))
  }

  async function disconnect() {
    await Promise.all(sessions.map(({ runtime }) => runtime.disconnect()))
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    for (const waiter of waiters.splice(0)) waiter.reject(new ResearchError('CANCELLED', '小红书会话池已关闭。'))
    await Promise.all(sessions.map(({ runtime }) => runtime.dispose()))
  }

  return { acquire, clearReferences, disconnect, dispose, sessions: () => sessions.map(({ id }) => id), maxSessions }
}

export type XhsSessionPool = ReturnType<typeof createXhsSessionPool>

export function defaultXhsSessionFactory(profile: string, baseProfile = xhsStorageDirectory(profile)): XhsSessionFactory {
  return (id) => createXhsRuntime(profile, {
    storageDirectory: `${baseProfile}-sessions-${id}`,
    seedStorageDirectory: baseProfile,
  })
}
