import type { ResearchTask, ResearchTaskResult } from './research-orchestration-contract.js'

export type ResearchCheckpoint = {
  jobs: { task: ResearchTask; result?: ResearchTaskResult; stopped?: boolean }[]
  corrections: string[]
}

type Execute = (task: ResearchTask, signal: AbortSignal) => Promise<ResearchTaskResult>

/** Owns all jobs in one run. Unfinished jobs remain in the checkpoint when the run pauses. */
export class ResearchJobs {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>()
  private write: Promise<void> = Promise.resolve()
  private failure?: unknown

  constructor(readonly checkpoint: ResearchCheckpoint, private readonly signal: AbortSignal,
    private readonly save: () => Promise<void>, private readonly wake: () => void) {}

  get pending() { return this.active.size > 0 }

  async add(tasks: ResearchTask[], execute: Execute) {
    this.signal.throwIfAborted()
    this.checkError()
    const existing = new Set(this.checkpoint.jobs.map(({ task }) => task.id))
    if (this.checkpoint.jobs.length + tasks.length > 24) throw new Error('本次调研最多创建 24 个作业。')
    if (tasks.some(({ id }) => existing.has(id))) throw new Error('作业编号已使用，请查看进度或使用新的编号。')
    const jobs = tasks.map(task => ({ task }))
    this.checkpoint.jobs.push(...jobs)
    await this.persist()
    this.signal.throwIfAborted()
    for (const job of jobs) this.launch(job, execute)
  }

  resume(execute: Execute) {
    this.signal.throwIfAborted()
    for (const job of this.checkpoint.jobs) if (!job.result && !job.stopped) this.launch(job, execute)
  }

  list(ids: string[] = []) {
    this.checkError()
    return this.checkpoint.jobs.filter(({ task }) => !ids.length || ids.includes(task.id)).map(({ task, result, stopped }) => ({
      id: task.id, source: task.source, objective: task.objective,
      status: stopped ? 'cancelled' : result?.status ?? (this.active.has(task.id) ? 'running' : 'pending'),
      ...(result && !stopped ? { result } : {}),
    }))
  }

  async stop(ids: string[]) {
    this.signal.throwIfAborted()
    const jobs = this.checkpoint.jobs.filter(({ task }) => ids.includes(task.id))
    if (!jobs.length) throw new Error('找不到要停止的调研作业。')
    for (const job of jobs) {
      job.stopped = true
      this.active.get(job.task.id)?.controller.abort(new Error('调研作业已停止。'))
    }
    await this.persist()
  }

  async drain() {
    await Promise.all([...this.active.values()].map(job => job.done))
    await this.write
    this.checkError()
  }

  private launch(job: ResearchCheckpoint['jobs'][number], execute: Execute) {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.signal])
    const done = Promise.resolve().then(async () => {
      const result = await execute(job.task, signal)
      if (!signal.aborted && !job.stopped) {
        job.result = result
        await this.persist()
      }
    }).catch(error => { this.failure ??= error }).finally(() => {
      this.active.delete(job.task.id)
      if (!this.signal.aborted && !this.active.size) this.wake()
    })
    this.active.set(job.task.id, { controller, done })
  }

  private persist() {
    const saved = this.write.then(() => this.save())
    this.write = saved.catch(error => { this.failure ??= error })
    return saved
  }

  private checkError() { if (this.failure) throw this.failure }
}
