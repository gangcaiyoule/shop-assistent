import { z } from 'zod'
import type { CellValue, DataContext, QueryResult, RangeRef } from './data-contract.js'

export type TableReference = {
  id: string
  kind: 'table'
  context: DataContext
  label?: string
  revision?: string
}

export type ChartReference = {
  id: string
  kind: 'chart'
  chartId: string
  title: string
  resultId: string
  columns: QueryResult['columns']
  rows: Record<string, CellValue>[]
  sources: RangeRef[]
  label?: string
}

export type ContextReference = TableReference | ChartReference
export type ChatSendOptions = {
  references?: ContextReference[]
  attachmentIds?: string[]
  workbookIds?: string[]
  webEnabled?: boolean
}

const identifier = z.string().min(1).max(128)
export const cellValueSchema = z.union([z.string().max(32767), z.number().finite(), z.boolean(), z.null()])
export const rangeAddressSchema = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/i)
export const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/)
const columnId = z.string().regex(/^[A-Z]{1,3}$/)
export const sheetFiltersSchema = z.array(z.discriminatedUnion('op', [
  z.object({ columnId, op: z.enum(['eq', 'neq', 'gte', 'lte', 'contains']), value: cellValueSchema }),
  z.object({ columnId, op: z.literal('in'), value: z.array(cellValueSchema).max(500) }),
])).max(12)
export const dataContextSchema = z.object({
  fileId: identifier, sheetId: identifier, range: rangeAddressSchema.optional(), filters: sheetFiltersSchema.optional(),
  rowCount: z.int().nonnegative().optional(), revision: revisionSchema.optional(),
  rowIds: z.array(z.int().min(1).max(1_048_576)).max(20_000).optional(),
})
const rangeRefSchema = z.object({ fileId: identifier, sheetId: identifier, range: rangeAddressSchema })
export const contextReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ id: identifier, kind: z.literal('table'), context: dataContextSchema, label: z.string().max(240).optional(), revision: revisionSchema.optional() }),
  z.object({
    id: identifier, kind: z.literal('chart'), chartId: identifier, title: z.string().min(1).max(240), resultId: identifier,
    columns: z.array(z.object({ key: z.string().max(128), label: z.string().max(240), kind: z.enum(['text', 'number', 'date', 'boolean', 'mixed', 'empty']), unit: z.string().max(40).optional() })).max(50),
    rows: z.array(z.record(z.string().max(128), cellValueSchema)).max(2_000), sources: z.array(rangeRefSchema).max(500), label: z.string().max(240).optional(),
  }),
])
export const chatSendOptionsSchema = z.object({
  references: z.array(contextReferenceSchema).max(32).optional(),
  attachmentIds: z.array(z.uuid()).max(12).optional(), webEnabled: z.boolean().optional(),
  workbookIds: z.array(z.uuid()).max(32).optional(),
})

/** Labels are presentation only; the frozen source and filters determine identity. */
export function referenceKey(reference: ContextReference) {
  if (reference.kind === 'chart') return JSON.stringify(['chart', reference.chartId, reference.resultId, reference.rows])
  const { context } = reference
  return JSON.stringify(['table', context.fileId, context.sheetId, context.range ?? '', reference.revision ?? context.revision ?? '', context.filters ?? [], context.rowIds ?? []])
}

export function appendReference(previous: ContextReference[], reference: ContextReference): ContextReference[] {
  return previous.some((item) => referenceKey(item) === referenceKey(reference)) ? previous : [...previous, reference]
}
