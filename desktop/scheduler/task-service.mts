import { applyEvent, type ChatEvent, type Turn } from '../protocol.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { DesktopTasks, TaskChildRun, TaskDefinition, TaskEvent, TaskExecutionResult, TaskInput, TaskRun } from '../task-contract.js'
import { nextScheduledAt } from './schedule.js'
import { parseTaskInput, taskInputSchema } from './validation.js'
import { outputArtifactSchema } from '../artifact-contract.js'

export type TaskServiceOptions = {
  execute: (task: TaskDefinition, run: TaskRun, signal: AbortSignal, progress: (event: ChatEvent) => void) => Promise<TaskExecutionResult>
  canRun?: () => boolean
  validateTask?: (task: TaskInput) => void | Promise<void>
  onChanged?: (event: TaskEvent) => void
  notify?: (task: TaskDefinition, run: TaskRun) => Promise<void>
  onError?: (error: Error) => void
  now?: () => Date
  checkIntervalMs?: number
  executionTimeoutMs?: number
  abortGraceMs?: number
  maxQueuedRuns?: number
  maxHistory?: number
  maxConcurrentRuns?: number
}

export type TaskService = DesktopTasks & {
  start(): Promise<void>
  shutdown(): Promise<void>
  checkNow(): Promise<void>
  whenIdle(): Promise<void>
}

type State = { version: 1; tasks: TaskDefinition[]; runs: TaskRun[] }
const statusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'])
const instant = z.iso.datetime({ offset: true })
const definitionSchema = taskInputSchema.omit({ id: true }).extend({
  id: z.uuid(), revision: z.int().min(1), createdAt: instant, updatedAt: instant,
  nextRunAt: instant.optional(), lastRunAt: instant.optional(), lastStatus: statusSchema.optional(),
})
const runSchema = z.object({
  id: z.uuid(), taskId: z.uuid(), taskTitle: z.string(), taskRevision: z.int().min(1),
  trigger: z.enum(['schedule', 'manual']), status: statusSchema, scheduledAt: instant,
  startedAt: instant.optional(), finishedAt: instant.optional(), snapshot: taskInputSchema.omit({ id: true }),
  parts: z.array(z.discriminatedUnion('type', [z.object({ type: z.literal('text'), text: z.string(), final: z.boolean().optional() }), z.object({ type: z.literal('tool'), call_id: z.string() }), z.object({ type: z.literal('steering'), id: z.string() })])).optional(),
  lastActivityAt: instant.optional(),
  output: z.string(), tools: z.array(z.object({
    call_id: z.string(), tool: z.string(), input: z.unknown(), result: z.unknown().optional(),
    ok: z.boolean().optional(), elapsedSeconds: z.number().optional(),
  })), charts: z.array(z.unknown()).optional(), error: z.string().optional(),
  artifacts: z.array(outputArtifactSchema).max(100).optional(),
  notificationSent: z.boolean().optional(), notificationError: z.string().optional(),
  checkResult: z.object({
    state: z.enum(['clear', 'shortage', 'unavailable']), checkedDate: z.string().optional(),
    count: z.number().int().min(0), thresholdDays: z.number().positive(),
    reason: z.enum(['missing_workbook', 'missing_date']).optional(),
  }).optional(),
  children: z.array(z.object({
    taskId: z.string(), role: z.string(), source: z.string(), objective: z.string().optional(), status: z.enum(['running', 'succeeded', 'partial', 'failed', 'cancelled', 'timeout']),
    startedAt: instant.optional(), finishedAt: instant.optional(), parentRunId: z.uuid(), kind: z.enum(['research_worker', 'agent_worker', 'synthesis_worker']),
    output: z.string().optional(), error: z.string().optional(), returnedCount: z.number().int().min(0).optional(), warnings: z.array(z.string()).optional(),
  })).max(20).optional(),
})
const stateSchema = z.object({ version: z.literal(1), tasks: z.array(definitionSchema).max(1000), runs: z.array(runSchema).max(10000) })
const pending = (run: TaskRun) => run.status === 'queued' || run.status === 'running'
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const clone = <T,>(value: T): T => structuredClone(value)

function inputSnapshot(task: TaskInput): TaskInput {
  const { id: _id, ...input } = parseTaskInput(task)
  return input
}

/** Coalesce a long sleep into the most recent due occurrence. */
function latestDueAt(task: TaskDefinition, now: Date) {
  const { schedule, timezone } = task
  if (schedule.kind === 'once') return new Date(schedule.at).toISOString()
  if (schedule.kind === 'interval') {
    const duration = schedule.minutes * 60_000
    const anchor = Date.parse(task.createdAt)
    return new Date(anchor + Math.max(1, Math.floor((now.getTime() - anchor) / duration)) * duration).toISOString()
  }
  let due = task.nextRunAt!
  let cursor = nextScheduledAt(schedule, timezone, new Date(now.getTime() - 8 * 86_400_000))
  for (let count = 0; cursor && Date.parse(cursor) <= now.getTime() && count < 10; count += 1) {
    due = cursor
    cursor = nextScheduledAt(schedule, timezone, new Date(cursor))
  }
  return due
}

/** Atomic persisted scheduler. The injected executor owns workspace and SDK isolation. */
export function createTaskService(profile: string, options: TaskServiceOptions): TaskService {
  const folder = join(profile, 'scheduled-tasks')
  const path = join(folder, 'state.json')
  const now = options.now ?? (() => new Date())
  const maxQueued = options.maxQueuedRuns ?? 20
  const maxHistory = options.maxHistory ?? 200
  const maxConcurrentRuns = Math.max(1, Math.floor(options.maxConcurrentRuns ?? 1))
  const listeners = new Set<(event: TaskEvent) => void>()
  let state: State | undefined
  let serial: Promise<unknown> = Promise.resolve()
  let timer: ReturnType<typeof setInterval> | undefined
  let started = false, stopping = false, halted = false
  let pumping: Promise<void> | undefined
  const activeRuns = new Map<string, { id: string; controller: AbortController; reason?: 'cancelled' | 'interrupted' | 'timeout'; done: Promise<void> }>()

  function emit(event: TaskEvent) {
    for (const listener of [options.onChanged, ...listeners]) {
      try { listener?.(clone(event)) } catch (error) { report(error) }
    }
  }
  function report(error: unknown) {
    const value = error instanceof Error ? error : new Error(String(error))
    if (options.onError) options.onError(value)
    else console.error('[scheduled-tasks]', value.message)
  }
  async function write(next: State) {
    await mkdir(folder, { recursive: true })
    const temporary = join(folder, `state.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, path)
    } finally { await unlink(temporary).catch(() => {}) }
    state = next
  }
  async function initialize() {
    if (state) return
    let loaded: State
    try {
      const raw = await readFile(path, 'utf8')
      const parsed = stateSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) throw new Error('任务配置格式无效')
      loaded = parsed.data as State
      if (new Set(loaded.tasks.map((task) => task.id)).size !== loaded.tasks.length
        || new Set(loaded.runs.map((run) => run.id)).size !== loaded.runs.length) throw new Error('任务编号重复')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') loaded = { version: 1, tasks: [], runs: [] }
      else throw new Error(`无法读取定时任务，原文件已保留：${errorText(error)}`)
    }
    const interrupted = loaded.runs.filter(pending)
    if (interrupted.length) {
      for (const run of interrupted) {
        run.status = 'interrupted'; run.finishedAt = now().toISOString()
        run.error = '应用在任务完成前退出，本次执行已中断，可手动重新运行。'
        const task = loaded.tasks.find((item) => item.id === run.taskId)
        if (task) { task.lastStatus = run.status; task.lastRunAt = run.startedAt ?? run.scheduledAt }
      }
      await write(loaded)
    } else state = loaded
  }
  function locked<T>(action: () => Promise<T> | T): Promise<T> {
    const operation = serial.then(async () => { await initialize(); return action() })
    serial = operation.catch(() => {})
    return operation
  }
  async function commit(next: State, events: TaskEvent[] = [{ type: 'changed' }]) {
    const completed = next.runs.filter((run) => !pending(run))
    const keep = new Set(completed.slice(-maxHistory).map((run) => run.id))
    next.runs = next.runs.filter((run) => pending(run) || keep.has(run.id))
    await write(next)
    events.forEach(emit)
  }
  function assertWritable() {
    if (stopping) throw new Error('应用正在退出，无法修改定时任务。')
  }
  function findTask(id: string, next = state!) {
    const task = next.tasks.find((item) => item.id === id)
    if (!task) throw new Error('找不到这个任务，可能已经被删除。')
    return task
  }
  function newRun(task: TaskDefinition, trigger: TaskRun['trigger'], scheduledAt: string): TaskRun {
    return { id: randomUUID(), taskId: task.id, taskTitle: task.title, taskRevision: task.revision,
      trigger, status: 'queued', scheduledAt, snapshot: inputSnapshot(task), output: '', tools: [] }
  }
  function assertCanQueue(task: TaskDefinition) {
    if (halted) throw new Error('上一次任务没有及时停止，请重启应用后再执行。')
    if (state!.runs.some((run) => run.taskId === task.id && pending(run))) throw new Error('这个任务已在等待或执行中，请等待完成后再运行。')
    if (state!.runs.filter((run) => run.status === 'queued').length >= maxQueued) throw new Error('等待执行的任务过多，请稍后再试。')
  }
  function kick() {
    if (!started || stopping || halted || pumping) return
    pumping = fill().catch((error) => { halted = true; report(error) }).finally(() => {
      pumping = undefined
      if (activeRuns.size < maxConcurrentRuns && state?.runs.some((run) => run.status === 'queued') && options.canRun?.() !== false) kick()
    })
  }

  async function fill() {
    while (started && !stopping && !halted && activeRuns.size < maxConcurrentRuns && options.canRun?.() !== false) {
      const selected = await locked(async () => {
        if (stopping || activeRuns.size >= maxConcurrentRuns || options.canRun?.() === false) return
        const next = clone(state!)
        const run = next.runs.find((item) => item.status === 'queued')
        if (!run) return
        const definition = findTask(run.taskId, next)
        const task = { ...definition, ...clone(run.snapshot), revision: run.taskRevision }
        run.status = 'running'; run.startedAt = now().toISOString()
        definition.lastRunAt = run.startedAt; definition.lastStatus = 'running'
        const controller = new AbortController()
        await commit(next, [{ type: 'run', run }, { type: 'changed' }])
        return { run: clone(run), task, controller }
      })
      if (!selected) break
      const execution = executeRun(selected.run, selected.task, selected.controller).catch((error) => {
        halted = true
        report(error)
      })
      activeRuns.set(selected.run.id, { id: selected.run.id, controller: selected.controller, done: execution })
      void execution.finally(() => {
        activeRuns.delete(selected.run.id)
        kick()
      })
    }
  }

  async function executeRun(run: TaskRun, task: TaskDefinition, controller: AbortController) {
    const timeout = options.executionTimeoutMs && options.executionTimeoutMs > 0 ? setTimeout(() => {
      const active = activeRuns.get(run.id)
      if (active) { active.reason = 'timeout'; controller.abort(new Error('任务超过执行时限，已停止。')) }
    }, options.executionTimeoutMs) : undefined
    const live: Turn = { question: task.prompt, answer: '', tools: [], finished: false }
    let progressTimer: ReturnType<typeof setTimeout> | undefined
    let acceptingProgress = true, dirty = false
    let lastActivityAt: string | undefined
    const flushProgress = () => locked(async () => {
      if (!dirty || activeRuns.get(run.id)?.controller !== controller) return
      dirty = false
      const next = clone(state!)
      const target = next.runs.find((item) => item.id === run.id)
      if (!target || target.status !== 'running') return
      Object.assign(target, { output: live.answer, tools: clone(live.tools), parts: clone(live.parts), charts: clone(live.charts), artifacts: clone(live.artifacts), children: live.researchTasks?.map((child): TaskChildRun => ({ ...child, parentRunId: run.id, kind: 'research_worker', objective: child.objective ?? child.role })), lastActivityAt })
      await commit(next, [{ type: 'run', run: target }])
    })
    const progress = (event: ChatEvent) => {
      if (!acceptingProgress || controller.signal.aborted) return
      applyEvent(live, event)
      dirty = true; lastActivityAt = now().toISOString()
      if (!progressTimer) progressTimer = setTimeout(() => {
        progressTimer = undefined
        void flushProgress().catch(report)
      }, 250)
    }
    let execution: Promise<TaskExecutionResult> | undefined
    let result: TaskExecutionResult | undefined
    let failure: unknown
    try {
      await options.validateTask?.(run.snapshot)
      if (controller.signal.aborted) throw controller.signal.reason
      execution = Promise.resolve().then(() => options.execute(clone(task), clone(run), controller.signal, progress))
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason)
        else controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('任务已停止。')), { once: true })
      })
      result = await Promise.race([execution, aborted])
    } catch (error) { failure = error }
    finally { if (timeout) clearTimeout(timeout) }

    if (controller.signal.aborted && execution) {
      let grace: ReturnType<typeof setTimeout> | undefined
      const settled = await Promise.race([
        execution.then((value) => { result ??= value; return true }, () => true),
        new Promise<false>((resolve) => { grace = setTimeout(() => resolve(false), options.abortGraceMs ?? 5_000) }),
      ])
      if (grace) clearTimeout(grace)
      if (!settled) { halted = true; failure = new Error('任务没有及时停止，请重启应用后再运行任务。') }
    }
    acceptingProgress = false
    if (progressTimer) clearTimeout(progressTimer)
    await flushProgress()
    const reason = activeRuns.get(run.id)?.reason
    let completed!: TaskRun
    await locked(async () => {
      const next = clone(state!)
      const target = next.runs.find((item) => item.id === run.id)
      if (!target) return
      if (result) { target.output = result.output; target.tools = result.tools ?? target.tools; target.charts = result.charts ?? target.charts; target.artifacts = result.artifacts ?? target.artifacts; target.parts = result.parts ?? target.parts; target.children = result.children ?? target.children; if (result.checkResult) target.checkResult = result.checkResult }
      for (const tool of target.tools) if (tool.result === undefined) { tool.ok = false; tool.result = { error: '调用未完成，本次执行已结束。' } }
      const allToolsFailed = !!target.tools.length && target.tools.every((tool) => tool.ok === false)
      target.status = halted ? 'failed' : reason === 'cancelled' ? 'cancelled' : reason === 'interrupted' ? 'interrupted'
        : failure || result?.error || allToolsFailed ? 'failed' : 'succeeded'
      target.error = target.status === 'succeeded' ? undefined : halted ? errorText(failure)
        : reason === 'cancelled' ? '本次执行已取消。' : reason === 'interrupted' ? '应用退出，本次执行已中断。'
          : reason === 'timeout' ? '任务超过执行时限，已停止。' : result?.error ?? (failure ? errorText(failure) : '所有工具调用均失败，未获得可验证结果。')
      target.finishedAt = now().toISOString()
      const definition = next.tasks.find((item) => item.id === target.taskId)
      if (definition) { definition.lastStatus = target.status; definition.lastRunAt = target.startedAt ?? target.scheduledAt }
      await commit(next, [{ type: 'run', run: target }, { type: 'changed' }])
      completed = clone(target)
    })
    if (task.notifyOnFinish && result?.notify !== false && options.notify && ['succeeded', 'failed'].includes(completed.status)) {
      let notificationError: string | undefined
      try { await options.notify(task, clone(completed)) } catch (error) { notificationError = errorText(error) }
      await locked(async () => {
        const next = clone(state!)
        const target = next.runs.find((item) => item.id === run.id)
        if (!target) return
        target.notificationSent = !notificationError; target.notificationError = notificationError
        await commit(next, [{ type: 'run', run: target }])
      })
    }
  }
  const service: TaskService = {
    async start() {
      const initialized = await locked(() => {
        if (stopping) throw new Error('任务服务已经关闭。')
        if (started) return false
        started = true
        timer = setInterval(() => { void service.checkNow().catch(report) }, options.checkIntervalMs ?? 15_000)
        timer.unref?.()
        return true
      })
      if (initialized) await service.checkNow()
    },
    async checkNow() {
      await locked(async () => {
        if (!started || stopping || halted) return
        const at = now(), next = clone(state!)
        const events: TaskEvent[] = []
        for (const task of next.tasks) {
          if (!task.enabled || !task.nextRunAt || Date.parse(task.nextRunAt) > at.getTime()) continue
          if (next.runs.some((run) => run.taskId === task.id && pending(run))) continue
          if (next.runs.filter((run) => run.status === 'queued').length >= maxQueued) break
          const run = newRun(task, 'schedule', latestDueAt(task, at))
          next.runs.push(run)
          task.nextRunAt = nextScheduledAt(task.schedule, task.timezone, at, new Date(task.createdAt))
          events.push({ type: 'run', run })
        }
        if (events.length) await commit(next, [...events, { type: 'changed' }])
      })
      kick()
    },
    async shutdown() {
      stopping = true; started = false
      if (timer) clearInterval(timer)
      for (const active of activeRuns.values()) { active.reason = 'interrupted'; active.controller.abort(new Error('应用正在退出。')) }
      await pumping
      while (activeRuns.size) await Promise.all([...activeRuns.values()].map((run) => run.done))
      await locked(async () => {
        const next = clone(state!), queued = next.runs.filter((run) => run.status === 'queued')
        for (const run of queued) {
          run.status = 'interrupted'; run.finishedAt = now().toISOString(); run.error = '应用退出，等待中的执行已中断。'
        }
        if (queued.length) await commit(next, [...queued.map((run): TaskEvent => ({ type: 'run', run })), { type: 'changed' }])
      })
    },
    async whenIdle() { await serial; while (pumping || activeRuns.size) { if (pumping) await pumping; else await Promise.all([...activeRuns.values()].map((run) => run.done)) }; await serial },
    async list() { return locked(() => clone(state!.tasks).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) },
    async runs(taskId) { return locked(() => clone(state!.runs.filter((run) => !taskId || run.taskId === taskId)).reverse()) },
    async save(value) {
      return locked(async () => {
        assertWritable()
        const { id, ...input } = parseTaskInput(value)
        await options.validateTask?.(input)
        const at = now(), next = clone(state!)
        const old = id ? findTask(id, next) : undefined
        if (!old && next.tasks.length >= 1000) throw new Error('任务数量已达上限，请删除不需要的任务。')
        const scheduleChanged = !old || JSON.stringify(old.schedule) !== JSON.stringify(input.schedule) || old.timezone !== input.timezone
        if (input.enabled && input.schedule.kind === 'once' && Date.parse(input.schedule.at) <= at.getTime()
          && (scheduleChanged || !old?.enabled)) throw new Error('单次任务的执行时间必须晚于现在。')
        const task: TaskDefinition = { ...input, id: old?.id ?? randomUUID(), revision: (old?.revision ?? 0) + 1,
          createdAt: old?.createdAt ?? at.toISOString(), updatedAt: at.toISOString(), lastRunAt: old?.lastRunAt, lastStatus: old?.lastStatus,
          nextRunAt: input.enabled ? !scheduleChanged && old?.enabled ? old.nextRunAt
            : nextScheduledAt(input.schedule, input.timezone, at, new Date(old?.createdAt ?? at)) : undefined }
        if (old) next.tasks[next.tasks.indexOf(old)] = task
        else next.tasks.push(task)
        const cancelled = !input.enabled ? next.runs.filter((run) => run.taskId === task.id && run.status === 'queued') : []
        for (const run of cancelled) { run.status = 'cancelled'; run.finishedAt = at.toISOString(); run.error = '任务已暂停，本次等待已取消。' }
        await commit(next, [...cancelled.map((run): TaskEvent => ({ type: 'run', run })), { type: 'changed' }])
        return clone(task)
      })
    },
    async setEnabled(id, enabled) {
      return locked(async () => {
        assertWritable()
        const next = clone(state!), task = findTask(id, next)
        if (task.enabled === enabled) return clone(task)
        if (enabled) await options.validateTask?.(inputSnapshot(task))
        if (enabled && task.schedule.kind === 'once' && Date.parse(task.schedule.at) <= now().getTime()) throw new Error('单次任务的时间已经过去，请编辑执行时间或立即运行。')
        task.enabled = enabled; task.revision += 1; task.updatedAt = now().toISOString()
        task.nextRunAt = enabled ? nextScheduledAt(task.schedule, task.timezone, now(), new Date(task.createdAt)) : undefined
        // Pausing also stops queued occurrences; an already running execution can be cancelled separately.
        const cancelled = !enabled ? next.runs.filter((run) => run.taskId === id && run.status === 'queued') : []
        for (const run of cancelled) { run.status = 'cancelled'; run.finishedAt = now().toISOString(); run.error = '任务已暂停，本次等待已取消。' }
        await commit(next, [...cancelled.map((run): TaskEvent => ({ type: 'run', run })), { type: 'changed' }])
        return clone(task)
      })
    },
    async remove(id) {
      await locked(async () => {
        assertWritable()
        findTask(id)
        if (state!.runs.some((run) => run.taskId === id && pending(run))) throw new Error('请先取消这个任务等待中或执行中的记录，再删除任务。')
        const next = clone(state!); next.tasks = next.tasks.filter((task) => task.id !== id)
        await commit(next)
      })
    },
    async runNow(id) {
      const run = await locked(async () => {
        assertWritable()
        const task = findTask(id)
        assertCanQueue(task)
        await options.validateTask?.(inputSnapshot(task))
        const next = clone(state!), run = newRun(task, 'manual', now().toISOString())
        next.runs.push(run)
        await commit(next, [{ type: 'run', run }, { type: 'changed' }])
        return clone(run)
      })
      kick()
      return run
    },
    async cancel(runId) {
      await locked(async () => {
        assertWritable()
        const next = clone(state!), run = next.runs.find((item) => item.id === runId)
        if (!run) throw new Error('找不到这次执行记录。')
        if (run.status === 'queued') {
          run.status = 'cancelled'; run.finishedAt = now().toISOString(); run.error = '本次等待已取消。'
          await commit(next, [{ type: 'run', run }, { type: 'changed' }])
        } else if (run.status === 'running') {
          const active = activeRuns.get(run.id)
          if (active) { active.reason = 'cancelled'; active.controller.abort(new Error('用户取消了任务。')) }
        }
      })
    },
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  return service
}
