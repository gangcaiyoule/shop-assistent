import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTaskService, nextScheduledAt } from '../desktop-dist/task-service.mjs'

const input = (overrides = {}) => ({ title: '门店检查', prompt: '检查工作目录中的经营数据并说明发现。', workspaceId: 'default',
  schedule: { kind: 'interval', minutes: 5 }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: false, ...overrides })

async function setup(t, options = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-tasks-'))
  let instant = new Date('2026-11-29T00:00:00Z')
  const executions = [], notifications = [], errors = []
  const service = createTaskService(profile, {
    execute: async (task, run) => { executions.push({ task, run }); return { output: '检查完成', tools: [] } },
    notify: async (task, run) => { notifications.push({ task, run }) },
    onError: (error) => errors.push(error), now: () => new Date(instant), checkIntervalMs: 60_000,
    ...options,
  })
  t.after(async () => { await service.shutdown(); await rm(profile, { recursive: true, force: true }) })
  return { profile, service, executions, notifications, errors, advance: (value) => { instant = new Date(value) } }
}

test('timezone, weekly and DST transitions schedule exactly once at the next local occurrence', () => {
  assert.equal(nextScheduledAt({ kind: 'daily', time: '09:30' }, 'Asia/Shanghai', new Date('2026-11-29T00:00Z')), '2026-11-29T01:30:00.000Z')
  assert.equal(nextScheduledAt({ kind: 'weekly', time: '09:00', days: [1, 3] }, 'Asia/Shanghai', new Date('2026-11-29T12:00Z')), '2026-11-30T01:00:00.000Z')
  assert.equal(nextScheduledAt({ kind: 'daily', time: '02:30' }, 'America/New_York', new Date('2026-03-08T05:00Z')), '2026-03-08T07:00:00.000Z')
  assert.equal(nextScheduledAt({ kind: 'daily', time: '01:30' }, 'America/New_York', new Date('2026-11-01T04:00Z')), '2026-11-01T05:30:00.000Z')
  assert.equal(nextScheduledAt({ kind: 'daily', time: '01:30' }, 'America/New_York', new Date('2026-11-01T05:31Z')), '2026-11-02T06:30:00.000Z')
})

test('sleep coalesces missed intervals into one latest run; manual execution preserves schedule and snapshot', async (t) => {
  const { service, executions, advance } = await setup(t)
  const task = await service.save(input())
  await service.start()
  advance('2026-11-29T02:02:00Z')
  await service.checkNow(); await service.whenIdle()
  assert.equal(executions.length, 1)
  let runs = await service.runs()
  assert.equal(runs[0].scheduledAt, '2026-11-29T02:00:00.000Z')
  assert.equal(runs[0].status, 'succeeded')
  const scheduled = (await service.list())[0].nextRunAt
  const manual = await service.runNow(task.id)
  await service.whenIdle()
  assert.equal(manual.trigger, 'manual')
  assert.equal((await service.list())[0].nextRunAt, scheduled)
  assert.equal(executions[1].run.id, manual.id)
  assert.notEqual(executions[0].run.id, manual.id)
  assert.equal(executions[1].task.revision, 1)
  assert.equal((await service.runs()).length, 2)
})

test('a closed execution gate defers tasks; queue is bounded, revisions freeze, pause clears queued work and deletion is guarded', async (t) => {
  let busy = true
  const { service, executions } = await setup(t, { canRun: () => !busy, maxQueuedRuns: 1 })
  const first = await service.save(input()), second = await service.save(input({ title: '第二个任务' }))
  await service.start()
  const run = await service.runNow(first.id)
  await assert.rejects(service.runNow(first.id), /等待或执行中/)
  await assert.rejects(service.runNow(second.id), /过多/)
  await assert.rejects(service.remove(first.id), /先取消/)
  await service.save({ ...input({ title: '新名称' }), id: first.id })
  busy = false
  await service.checkNow(); await service.whenIdle()
  assert.equal(executions.length, 1)
  assert.equal(executions[0].task.title, '门店检查')
  assert.equal(executions[0].task.revision, 1)
  assert.equal((await service.runs())[0].taskRevision, run.taskRevision)
  busy = true
  const queued = await service.runNow(second.id)
  await service.setEnabled(second.id, false)
  assert.equal((await service.runs()).find((value) => value.id === queued.id).status, 'cancelled')
  await service.remove(second.id)
  assert.equal((await service.list()).length, 1)
})

test('one-shot runs once, failed tool output remains failed, notification failure is recorded independently', async (t) => {
  const { service, advance } = await setup(t, {
    execute: async () => ({ output: '未获得数据', tools: [{ call_id: 'failed-call', tool: 'read_range', input: {}, result: '找不到文件', ok: false }] }),
    notify: async () => { throw new Error('系统通知不可用') },
  })
  await service.save(input({ schedule: { kind: 'once', at: '2026-11-29T00:01:00Z' }, notifyOnFinish: true }))
  await service.start()
  advance('2026-11-29T00:02:00Z')
  await service.checkNow(); await service.whenIdle()
  await service.checkNow(); await service.whenIdle()
  const runs = await service.runs()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'failed')
  assert.equal(runs[0].tools[0].ok, false)
  assert.equal(runs[0].output, '未获得数据')
  assert.equal(runs[0].notificationSent, false)
  assert.equal(runs[0].notificationError, '系统通知不可用')
  assert.equal((await service.list())[0].nextRunAt, undefined)
})

test('cancel aborts and awaits executor without overlap; shutdown interrupts active and queued work', async (t) => {
  let running = 0, highWater = 0, resolveStarted
  let started = new Promise((resolve) => { resolveStarted = resolve })
  const { service } = await setup(t, { execute: async (_task, _run, signal) => {
    running += 1; highWater = Math.max(highWater, running); resolveStarted()
    try { await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })); return { output: '停止完成' } }
    finally { running -= 1 }
  } })
  const first = await service.save(input()), second = await service.save(input())
  await service.start()
  const run = await service.runNow(first.id)
  await started
  await service.cancel(run.id); await service.whenIdle()
  assert.equal((await service.runs())[0].status, 'cancelled')
  started = new Promise((resolve) => { resolveStarted = resolve })
  await service.runNow(first.id); await started
  await service.runNow(second.id)
  await service.shutdown()
  const runs = await service.runs()
  assert.equal(runs[0].status, 'interrupted'); assert.equal(runs[1].status, 'interrupted')
  assert.equal(running, 0); assert.equal(highWater, 1)
})

test('timeout aborts the executor; a supplied failure preserves output and tool evidence', async (t) => {
  const { service } = await setup(t, { executionTimeoutMs: 10, execute: async (_task, _run, signal) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    return { output: 'partial output', error: '超时', tools: [] }
  } })
  const task = await service.save(input())
  await service.start(); await service.runNow(task.id); await service.whenIdle()
  assert.equal((await service.runs())[0].status, 'failed')
  assert.match((await service.runs())[0].error, /时限/)
  assert.equal((await service.runs())[0].output, 'partial output')
})

test('concurrent startup and shutdown cannot leave a timer or start a new execution', async (t) => {
  const { service, executions } = await setup(t)
  const starting = service.start()
  const shuttingDown = service.shutdown()
  const outcomes = await Promise.allSettled([starting, shuttingDown])
  assert.equal(outcomes[0].status, 'rejected')
  assert.match(outcomes[0].reason.message, /已经关闭/)
  assert.equal(outcomes[1].status, 'fulfilled')
  assert.equal(executions.length, 0)
  await assert.rejects(service.start(), /已经关闭/)
})

test('separate tasks execute sequentially and retained history remains bounded', async (t) => {
  let inFlight = 0, highWater = 0, finishFirst, markStarted
  const firstStarted = new Promise((resolve) => { markStarted = resolve })
  const finish = new Promise((resolve) => { finishFirst = resolve })
  let calls = 0
  const { service } = await setup(t, { maxHistory: 2, execute: async () => {
    calls += 1; inFlight += 1; highWater = Math.max(highWater, inFlight)
    if (calls === 1) { markStarted(); await finish }
    inFlight -= 1
    return { output: 'done' }
  } })
  const first = await service.save(input()), second = await service.save(input())
  await service.start(); await service.runNow(first.id); await firstStarted
  await service.runNow(second.id)
  assert.equal(calls, 1)
  finishFirst(); await service.whenIdle()
  assert.equal(calls, 2); assert.equal(highWater, 1)
  await service.runNow(first.id); await service.whenIdle()
  assert.equal((await service.runs()).length, 2)
})

test('configured concurrent runs execute in parallel', async (t) => {
  let inFlight = 0, highWater = 0, calls = 0, resolveBothStarted
  const bothStarted = new Promise((resolve) => { resolveBothStarted = resolve })
  let release
  const finish = new Promise((resolve) => { release = resolve })
  const { service } = await setup(t, {
    maxConcurrentRuns: 2,
    execute: async () => {
      calls += 1
      inFlight += 1
      highWater = Math.max(highWater, inFlight)
      if (calls === 2) resolveBothStarted()
      await finish
      inFlight -= 1
      return { output: 'done' }
    },
  })
  const first = await service.save(input({ title: '并行任务一' }))
  const second = await service.save(input({ title: '并行任务二' }))
  await service.start()
  await service.runNow(first.id)
  await service.runNow(second.id)
  await bothStarted
  assert.equal(highWater, 2)
  release()
  await service.whenIdle()
  assert.equal((await service.runs()).filter((run) => run.status === 'succeeded').length, 2)
})
test('restart marks saved queued/running records interrupted; history and schedules survive', async (t) => {
  const { service, profile } = await setup(t, { canRun: () => false })
  const task = await service.save(input())
  await service.start(); await service.runNow(task.id)
  // Simulate a process crash by opening its fully persisted state without a graceful shutdown.
  const restart = createTaskService(profile, { execute: async () => ({ output: 'done' }) })
  const recovered = await restart.runs()
  assert.equal(recovered[0].status, 'interrupted')
  assert.match(recovered[0].error, /退出/)
  assert.equal((await restart.list())[0].nextRunAt, task.nextRunAt)
  await restart.shutdown()
})

test('invalid inputs, workspace validation and corrupt persistence cannot silently replace user data', async (t) => {
  const { service, profile } = await setup(t, { validateTask: (task) => { if (task.workspaceId === 'gone') throw new Error('工作目录不可用') } })
  await assert.rejects(service.save(input({ schedule: { kind: 'weekly', days: [], time: '25:60' } })))
  await assert.rejects(service.save(input({ workspaceId: 'gone' })), /目录不可用/)
  await assert.rejects(service.save(input({ references: [{ kind: 'table', id: 'ref' }] })))
  await service.save(input())
  const path = join(profile, 'scheduled-tasks', 'state.json')
  await writeFile(path, '{broken')
  const restart = createTaskService(profile, { execute: async () => ({ output: '' }) })
  await assert.rejects(restart.list(), /原文件已保留/)
  await assert.rejects(restart.save(input()), /原文件已保留/)
  assert.equal(await readFile(path, 'utf8'), '{broken')
})


test('running progress is persisted and published before completion, in text/tool order', async (t) => {
  let finish, reportProgress, announceProgress
  const completed = new Promise((resolve) => { finish = resolve })
  const visible = new Promise((resolve) => { announceProgress = resolve })
  const { profile, service } = await setup(t, {
    onChanged(event) { if (event.type === 'run' && event.run.status === 'running' && event.run.output) announceProgress(event.run) },
    async execute(_task, _run, _signal, progress) {
      reportProgress = progress
      progress({ type: 'assistant_delta', text: '先搜索咖啡豆行情。' })
      progress({ type: 'tool_start', call_id: 'search-1', tool: 'WebSearch', input: { query: '咖啡豆 价格 2026' } })
      return completed
    },
  })
  const task = await service.save(input())
  await service.start(); const queued = await service.runNow(task.id)
  const running = await visible
  assert.equal(running.id, queued.id)
  assert.equal(running.status, 'running')
  assert.deepEqual(running.parts.map((part) => part.type), ['text', 'tool'])
  assert.equal(running.tools[0].result, undefined)
  assert.ok(running.lastActivityAt)
  const saved = JSON.parse(await readFile(join(profile, 'scheduled-tasks', 'state.json'), 'utf8'))
  assert.equal(saved.runs.at(-1).output, running.output)
  assert.equal((await service.runs())[0].tools[0].input.query, '咖啡豆 价格 2026')
  reportProgress({ type: 'tool_result', call_id: 'search-1', tool: 'WebSearch', input: {}, result: { sources: ['公开报价'] }, ok: true })
  reportProgress({ type: 'assistant_delta', text: '已取得公开报价，正在核对规格。' })
  finish({ output: '先搜索咖啡豆行情。已取得公开报价，正在核对规格。' })
  await service.whenIdle()
  const final = (await service.runs())[0]
  assert.equal(final.status, 'succeeded')
  assert.equal(final.tools[0].ok, true)
  assert.deepEqual(final.parts.map((part) => part.type), ['text', 'tool', 'text'])
  reportProgress({ type: 'assistant_delta', text: 'late event must be ignored' })
  assert.equal((await service.runs())[0].output, final.output)
  const restored = createTaskService(profile, { execute: async () => ({ output: '' }) })
  assert.deepEqual((await restored.runs())[0].parts, final.parts)
  await restored.shutdown()
})

test('built-in check results stay structured through persistence and notification', async (t) => {
  const checkResult = { state: 'shortage', checkedDate: '2026-12-27', count: 2, thresholdDays: 2 }
  const { service, notifications, profile } = await setup(t, {
    execute: async () => ({ output: '原料库存告警', notify: true, checkResult }),
  })
  const task = await service.save(input({ kind: 'builtin', builtinId: 'inventory-shortage', notifyOnFinish: true, webEnabled: false }))
  await service.start(); await service.runNow(task.id); await service.whenIdle()
  const run = (await service.runs())[0]
  assert.deepEqual(run.checkResult, checkResult)
  assert.deepEqual(notifications[0].run.checkResult, checkResult)
  const restored = createTaskService(profile, { execute: async () => ({ output: '' }) })
  assert.deepEqual((await restored.runs())[0].checkResult, checkResult)
  await restored.shutdown()
})

test('cancellation retains streamed evidence and settles the unfinished tool even when the executor throws', async (t) => {
  let announceProgress
  const visible = new Promise((resolve) => { announceProgress = resolve })
  const { service } = await setup(t, {
    onChanged(event) { if (event.type === 'run' && event.run.output) announceProgress() },
    async execute(_task, _run, signal, progress) {
      progress({ type: 'assistant_delta', text: '已找到价格来源。' })
      progress({ type: 'tool_start', tool: 'WebFetch', call_id: 'fetch', input: { url: 'https://example.com' } })
      await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      throw new Error('unreachable')
    },
  })
  const task = await service.save(input())
  await service.start(); const run = await service.runNow(task.id)
  await visible
  await service.cancel(run.id); await service.whenIdle()
  const cancelled = (await service.runs())[0]
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.output, '已找到价格来源。')
  assert.equal(cancelled.tools[0].ok, false)
  assert.deepEqual(cancelled.parts.map((part) => part.type), ['text', 'tool'])
})
