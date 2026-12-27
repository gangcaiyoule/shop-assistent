import { z } from 'zod'
import type { TaskInput } from '../task-contract.js'
import { contextReferenceSchema } from '../context-contract.js'
import { validTimezone } from './schedule.js'

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '请选择有效的执行时间。')
export const taskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.iso.datetime({ offset: true }) }),
  z.object({ kind: z.literal('daily'), time }),
  z.object({ kind: z.literal('weekly'), time, days: z.array(z.number().int().min(0).max(6)).min(1).max(7).transform((days) => [...new Set(days)].sort()) }),
  z.object({ kind: z.literal('interval'), minutes: z.number().int().min(1).max(525_600) }),
])

export const taskInputSchema = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, '请填写任务名称。').max(80, '任务名称最多 80 字。'),
  prompt: z.string().trim().min(1, '请填写任务内容。').max(10_000, '任务内容最多 10000 字。'),
  kind: z.enum(['agent', 'builtin']).optional(),
  builtinId: z.literal('inventory-shortage').optional(),
  workspaceId: z.string().min(1).max(128),
  schedule: taskScheduleSchema,
  timezone: z.string().min(1).max(80).refine(validTimezone, '请选择有效的时区。'),
  enabled: z.boolean(),
  notifyOnFinish: z.boolean(),
  webEnabled: z.boolean().optional(),
  references: z.array(contextReferenceSchema).max(30).optional(),
})

export const taskCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('list') }),
  z.object({ method: z.literal('save'), input: taskInputSchema }),
  z.object({ method: z.literal('remove'), id: z.uuid() }),
  z.object({ method: z.literal('setEnabled'), id: z.uuid(), enabled: z.boolean() }),
  z.object({ method: z.literal('runNow'), id: z.uuid() }),
  z.object({ method: z.literal('cancel'), runId: z.uuid() }),
  z.object({ method: z.literal('runs'), taskId: z.uuid().optional() }),
])

export function parseTaskInput(input: unknown): TaskInput & { id?: string } {
  const result = taskInputSchema.safeParse(input)
  if (!result.success) throw new Error(result.error.issues[0]?.message ?? '任务配置无效。')
  return result.data as TaskInput & { id?: string }
}
