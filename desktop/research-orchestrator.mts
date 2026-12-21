import { tool } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { researchOrchestratorInputSchema, parseResearchTaskInput, type ResearchBundle, type ResearchTask, type ResearchTaskResult } from './research-orchestration-contract.js'
import type { ResearchService } from './research-service.mjs'
import type { ResearchResult } from './research-contract.js'
import type { ChatEvent } from './protocol.js'
import type { XianyuDecide } from './research-xianyu.mjs'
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

export function createResearchOrchestratorTool(service: ResearchService, signal: AbortSignal, emit: (event: ChatEvent) => void, webEnabled: boolean, decide?: SuningDecide, xianyuDecide?: XianyuDecide, childAgent?: ResearchChildAgentRunner) {
  return tool('research_orchestrator', '自动创建两个到六个独立的只读研究子 Agent，并行执行后返回结构化 ResearchBundle。每个任务必须指定唯一 id、角色、渠道和完整 research 输入。只用于多渠道或多主题调研，不用于发布、评论回复或闲鱼托管写入。', researchOrchestratorInputSchema.shape, async (raw) => {
    const call_id = randomUUID()
    emit({ type: 'tool_start', tool: 'research_orchestrator', call_id, input: raw })
    try {
      const parsed = researchOrchestratorInputSchema.parse(raw)
      const ids = new Set<string>()
      const tasks = parsed.tasks.map((entry) => {
        if (ids.has(entry.id)) throw new Error(`研究任务 id 重复：${entry.id}`)
        ids.add(entry.id)
        const input = parseResearchTaskInput(entry.input)
        if (input.sources?.length !== 1 || input.sources[0] !== entry.source) throw new Error(`研究任务 ${entry.id} 的 source 与 input.sources 必须一致。`)
        return { ...entry, source: entry.source as ResearchTask['source'], input }
      })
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




