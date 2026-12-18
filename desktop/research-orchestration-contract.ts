import { z } from 'zod'
import { researchInputSchema, type ResearchInput, type ResearchResult } from './research-contract.js'
import { researchSources, type ResearchSource } from './research-sources.js'

export type ResearchTaskRole = 'xiaohongshu' | 'product' | 'bilibili' | 'evidence'

export type ResearchTask = {
  id: string
  role: ResearchTaskRole
  objective: string
  source: ResearchSource
  input: ResearchInput
}

export type ResearchTaskResult = {
  taskId: string
  role: ResearchTaskRole
  source: ResearchSource
  objective: string
  status: 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'timeout'
  scope: unknown
  findings: unknown[]
  evidence: unknown[]
  uncertainties: string[]
  conflicts: unknown[]
  result?: ResearchResult
  error?: string
  startedAt: string
  finishedAt: string
  durationMs: number
}

export type ResearchBundle = {
  tasks: ResearchTaskResult[]
  completed: number
  failed: number
  cancelled: number
  conflicts: unknown[]
  startedAt: string
  finishedAt: string
  durationMs: number
}

export const researchTaskSchema = z.object({
  id: z.string().trim().min(1).max(80),
  role: z.enum(['xiaohongshu', 'product', 'bilibili', 'evidence']),
  objective: z.string().trim().min(1).max(500),
  source: z.enum(researchSources),
  input: z.record(z.string(), z.unknown()),
}).strict()

export const researchOrchestratorInputSchema = z.object({
  tasks: z.array(researchTaskSchema).min(2).max(6),
}).strict()

export function parseResearchTaskInput(input: Record<string, unknown>): ResearchInput {
  return researchInputSchema.parse(input)
}


