import { tool } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { researchOrchestratorInputSchema, parseResearchTaskInput, type ResearchBundle, type ResearchTask, type ResearchTaskResult } from './research-orchestration-contract.js'
import type { ResearchService } from './research-service.mjs'
import type { ResearchResult } from './research-contract.js'
import type { ChatEvent } from './protocol.js'
import type { XianyuDecide } from './research-xianyu.mjs'
import { z } from 'zod'
import type { ResearchJobs } from './research-jobs.mjs'
import type { SuningDecide } from './research-suning.mjs'

export type ResearchChildAgentRunner = (input: {
  task: ResearchTask
  signal: AbortSignal
  emit: (event: ChatEvent) => void
  onExecutionStart: () => void
}) => Promise<ResearchResult>

const WORKER_TIMEOUT_MS = 90_000
const XHS_WORKER_TIMEOUT_MS = 360_000

function resultError(result: ResearchResult) {
  return result.sourceResults.find((entry) => entry.status === 'failed')?.error?.message
}

function taskResult(task: ResearchTask, result: ResearchResult, startedAt: number, finishedAt: number): ResearchTaskResult {
  const findings = result.sourceResults.flatMap((entry) => entry.items)
  const evidence = result.sourceResults.flatMap((entry) => entry.items.map((item) => ({
    source: entry.source, refId: item.refId, url: item.url, title: item.title, publishedAt: item.publishedAt,
  })))
  const uncertainties = result.sourceResults.flatMap((entry) => entry.warnings)
  const status = result.status === 'success' ? 'succeeded' : result.status === 'partial' ? 'partial' : 'failed'
  return {
    taskId: task.id, role: task.role, source: task.source, objective: task.objective, status,
    scope: result.sourceResults.map((entry) => ({ source: entry.source, scope: entry.scope, fetchedAt: entry.fetchedAt, returnedCount: entry.returnedCount, completeness: entry.completeness })),
    findings, evidence, uncertainties, conflicts: [], result,
    ...(resultError(result) ? { error: resultError(result) } : {}),
    startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt,
  }
}

async function runWorker(task: ResearchTask, service: ResearchService, parentSignal: AbortSignal, emit: (event: ChatEvent) => void, webEnabled: boolean, decide?: SuningDecide, xianyuDecide?: XianyuDecide, childAgent?: ResearchChildAgentRunner): Promise<ResearchTaskResult> {
  const startedAt = Date.now()
  const call_id = randomUUID()
  const controller = new AbortController()
  const abort = () => controller.abort(parentSignal.reason ?? new Error('调研已停止。'))
  if (parentSignal.aborted) abort()
  else parentSignal.addEventListener('abort', abort, { once: true })
  let timeout: ReturnType<typeof setTimeout> | undefined
  const startExecutionTimeout = () => {
    if (timeout !== undefined) return
    const timeoutMs = task.source === 'xiaohongshu' ? XHS_WORKER_TIMEOUT_MS : WORKER_TIMEOUT_MS
    timeout = setTimeout(() => controller.abort(new Error('调研子任务超时。')), timeoutMs)
  }
  emit({ type: 'research_task_start', taskId: task.id, role: task.role, source: task.source, objective: task.objective, status: 'running', startedAt: new Date(startedAt).toISOString() })
  emit({ type: 'tool_start', tool: 'research', call_id, input: task.input, researchTaskId: task.id, agentRole: task.role })
  try {
    controller.signal.throwIfAborted()
    const result = await (childAgent
      ? childAgent({ task, signal: controller.signal, emit: (event) => {
          if (event.type === 'tool_start' || event.type === 'tool_result') {
            emit({ ...event, researchTaskId: task.id, agentRole: task.role })
          } else if (event.type === 'tool_progress') {
            emit(event)
          } else if (event.type === 'channel_recovery' || event.type === 'research_task_start' || event.type === 'research_task_result') {
            emit(event)
          }
        }, onExecutionStart: startExecutionTimeout })
      : service.execute(task.input, controller.signal, webEnabled, decide, xianyuDecide, startExecutionTimeout))
    controller.signal.throwIfAborted()
    const finishedAt = Date.now()
    const output = taskResult(task, result, startedAt, finishedAt)
    emit({ type: 'research_task_result', taskId: task.id, role: task.role, source: task.source, objective: task.objective, status: output.status, startedAt: output.startedAt, finishedAt: output.finishedAt })
    emit({ type: 'tool_result', tool: 'research', call_id, input: task.input, result: output.result ?? { status: output.status, error: output.error }, ok: output.status === 'succeeded' || output.status === 'partial', researchTaskId: task.id, agentRole: task.role })
    return output
  } catch (error) {
    const finishedAt = Date.now()
    const cancelled = parentSignal.aborted || controller.signal.reason instanceof Error && controller.signal.reason.message.includes('停止')
    const timedOut = !parentSignal.aborted && controller.signal.reason instanceof Error && controller.signal.reason.message.includes('超时')
    const output: ResearchTaskResult = {
      taskId: task.id, role: task.role, source: task.source, objective: task.objective,
      status: cancelled ? 'cancelled' : timedOut ? 'timeout' : 'failed', scope: {}, findings: [], evidence: [], uncertainties: [], conflicts: [],
      error: error instanceof Error ? error.message : '研究子任务失败。', startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt,
    }
    emit({ type: 'research_task_result', taskId: task.id, role: task.role, source: task.source, objective: task.objective, status: output.status, startedAt: output.startedAt, finishedAt: output.finishedAt })
    emit({ type: 'tool_result', tool: 'research', call_id, input: task.input, result: { status: output.status, error: output.error }, ok: false, researchTaskId: task.id, agentRole: task.role })
    return output
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
    parentSignal.removeEventListener('abort', abort)
  }
}

const backgroundPlanSchema = researchOrchestratorInputSchema.extend({ tasks: researchOrchestratorInputSchema.shape.tasks.min(1) })

function plannedTasks(raw: unknown, schema = researchOrchestratorInputSchema): ResearchTask[] {
  const parsed = schema.parse(raw)
  const ids = new Set<string>()
  return parsed.tasks.map((entry) => {
    if (ids.has(entry.id)) throw new Error(`研究任务 id 重复：${entry.id}`)
    ids.add(entry.id)
    const input = parseResearchTaskInput(entry.input)
    if (input.sources?.length !== 1 || input.sources[0] !== entry.source) throw new Error(`研究任务 ${entry.id} 的 source 与 input.sources 必须一致。`)
    return { ...entry, source: entry.source as ResearchTask['source'], input }
  })
}

export function createBackgroundResearchTools(jobs: ResearchJobs, service: ResearchService, emit: (event: ChatEvent) => void, webEnabled: boolean,
  resumed: boolean, decide?: SuningDecide, xianyuDecide?: XianyuDecide, childAgent?: ResearchChildAgentRunner) {
  const execute = (task: ResearchTask, signal: AbortSignal) => runWorker(task, service, signal, emit, webEnabled, decide, xianyuDecide, childAgent)
  const response = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
  const errorResponse = (error: unknown) => ({ ...response({ error: error instanceof Error ? error.message : '调研操作失败。' }), isError: true })
  const start = tool('research_orchestrator', '启动 1 到 6 个并行只读调研作业并立即返回。任务 id 在本次调研内唯一。完成事件将唤醒会话，用 research_jobs 查看结果。', backgroundPlanSchema.shape, async (raw) => {
    try {
      const tasks = plannedTasks(raw, backgroundPlanSchema)
      await jobs.add(tasks, execute)
      return response({ jobs: jobs.list(tasks.map(task => task.id)) })
    } catch (error) { return errorResponse(error) }
  })
  const status = tool('research_jobs', '读取后台调研作业的状态和已取得的资料。省略编号查看所有作业。', {
    ids: z.array(z.string()).max(24).optional(),
  }, async ({ ids }) => {
    try { return response({ jobs: jobs.list(ids) }) }
    catch (error) { return errorResponse(error) }
  })
  const stop = tool('stop_research_jobs', '停止用户调整范围后已不相关的指定调研作业。', {
    ids: z.array(z.string()).min(1).max(24),
  }, async ({ ids }) => {
    try { await jobs.stop(ids); return response({ jobs: jobs.list(ids) }) }
    catch (error) { return errorResponse(error) }
  })
  if (resumed) jobs.resume(execute)
  return [start, status, stop]
}

export function createResearchOrchestratorTool(service: ResearchService, signal: AbortSignal, emit: (event: ChatEvent) => void, webEnabled: boolean, decide?: SuningDecide, xianyuDecide?: XianyuDecide, childAgent?: ResearchChildAgentRunner) {
  return tool('research_orchestrator', '自动创建两个到六个独立的只读研究子 Agent，并行执行后返回结构化 ResearchBundle。每个任务必须指定唯一 id、角色、渠道和完整 research 输入。只用于多渠道或多主题调研，不用于发布、评论回复或闲鱼托管写入。', researchOrchestratorInputSchema.shape, async (raw) => {
    const call_id = randomUUID()
    emit({ type: 'tool_start', tool: 'research_orchestrator', call_id, input: raw })
    try {
      const tasks = plannedTasks(raw)
      const startedAt = Date.now()
      const results = await Promise.all(tasks.map((task) => runWorker(task, service, signal, emit, webEnabled, decide, xianyuDecide, childAgent)))
      const finishedAt = Date.now()
      const bundle: ResearchBundle = {
        tasks: results, completed: results.filter((result) => result.status === 'succeeded').length,
        failed: results.filter((result) => result.status === 'failed' || result.status === 'timeout').length,
        cancelled: results.filter((result) => result.status === 'cancelled').length,
        conflicts: [], startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt,
      }
      const usable = bundle.completed > 0 || results.some((result) => result.status === 'partial')
      emit({ type: 'tool_result', tool: 'research_orchestrator', call_id, input: raw, result: bundle, ok: usable })
      return { content: [{ type: 'text' as const, text: JSON.stringify(bundle) }], ...(!usable ? { isError: true } : {}) }
    } catch (error) {
      const result = { error: { code: signal.aborted ? 'CANCELLED' : 'BAD_INPUT', message: signal.aborted ? '调研已停止。' : error instanceof Error ? error.message : '编排参数无效。' } }
      emit({ type: 'tool_result', tool: 'research_orchestrator', call_id, input: raw, result, ok: false })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: true }
    }
  })
}




