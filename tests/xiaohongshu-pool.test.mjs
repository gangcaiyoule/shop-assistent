import test from 'node:test'
import assert from 'node:assert/strict'
import { createXhsSessionPool } from '../desktop-dist/xiaohongshu-session-pool.mjs'
import { createResearchService } from '../desktop-dist/research-service.mjs'

function fakeRuntime(onCall = async () => undefined) {
  let enabled = true
  return {
    async status() { return { enabled, connected: true, message: 'test' } },
    async call(name, args, signal) { return onCall(name, args, signal) },
    async disconnect() { enabled = false },
    async dispose() { enabled = false },
    clearReferences() {},
    rememberReference() {},
  }
}

test('xhs session pool leases independent sessions concurrently and queues the rest', async () => {
  const pool = createXhsSessionPool({
    profile: 'test',
    base: fakeRuntime(),
    maxSessions: 2,
    createSession: () => fakeRuntime(),
  })
  const first = await pool.acquire(new AbortController().signal)
  const second = await pool.acquire(new AbortController().signal)
  let thirdStarted = false
  const third = pool.acquire(new AbortController().signal).then((lease) => { thirdStarted = true; return lease })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(thirdStarted, false)
  assert.notEqual(first.session.id, second.session.id)
  first.release()
  const thirdLease = await third
  assert.equal(thirdStarted, true)
  assert.equal(thirdLease.session.id, first.session.id)
  second.release()
  thirdLease.release()
  await pool.dispose()
})

test('aborting an assigned waiter releases the session after status resolution', async () => {
  let resolveStatus
  const slow = { ...fakeRuntime(), status: async () => new Promise((resolve) => { resolveStatus = resolve }) }
  const controller = new AbortController()
  const pool = createXhsSessionPool({ profile: 'test', base: slow, maxSessions: 1 })
  const pending = pool.acquire(controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  resolveStatus({ enabled: true, connected: true, message: 'test' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await pool.dispose()
})

test('a reference-bound task waits for its original session instead of switching sessions', async () => {
  const pool = createXhsSessionPool({
    profile: 'test',
    base: fakeRuntime(),
    maxSessions: 2,
    createSession: () => fakeRuntime(),
  })
  const first = await pool.acquire(new AbortController().signal)
  const second = await pool.acquire(new AbortController().signal)
  let rebound = false
  const waiting = pool.acquire(new AbortController().signal, first.session.id).then((lease) => { rebound = lease.session.id === first.session.id; return lease })
  second.release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(rebound, false)
  first.release()
  const lease = await waiting
  assert.equal(rebound, true)
  lease.release()
  await pool.dispose()
})

test('research service runs same-channel searches on separate sessions', async (t) => {
  let active = 0
  let peak = 0
  const feeds = { feeds: [{ id: 'note-1', xsecToken: 'token', noteCard: { displayTitle: '测试笔记', user: { nickname: '作者' }, interactInfo: { likedCount: '1' } } }] }
  const runtime = fakeRuntime(async (_name, _args, signal) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 25)
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
    active -= 1
    return { content: [{ type: 'text', text: JSON.stringify(feeds) }] }
  })
  const pool = createXhsSessionPool({ profile: 'test', base: runtime, maxSessions: 2, createSession: () => fakeRuntime(async (_name, _args, signal) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 25)
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
    active -= 1
    return { content: [{ type: 'text', text: JSON.stringify(feeds) }] }
  }) })
  const service = createResearchService('test-profile', { xhs: runtime, xhsPool: pool, searchInterval: 0, run: async () => { throw new Error('OpenCLI should not run') } })
  t.after(() => service.dispose())
  const input = { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '杭州下沙咖啡店' }
  const [first, second] = await Promise.all([service.execute(input, new AbortController().signal), service.execute({ ...input, query: '杭州下沙饮品店' }, new AbortController().signal)])
  assert.equal(first.status, 'success')
  assert.equal(second.status, 'success')
  assert.equal(peak, 2)
})
