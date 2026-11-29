import { describeFilters } from './sheet-filters.js'
import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { collectChartPoints } from './chart-points.js'
import { scopedWorkbookStore } from './data-scope.mjs'
import type { ContextReference } from './context-contract.js'
import {
  comparePeriods, comparePeriodsSchema, queryTable, queryTableSchema,
} from './data-analysis.mjs'
import type {
  CellValue, ChartComparison, ChartSpec, DataContext, QueryResult, SheetPage, WorkbookStore,
} from './data-contract.js'
import type { ChatEvent } from './protocol.js'

const sheetId = z.string().max(128).optional()
const selector = { sheetId, fileId: sheetId, referenceId: sheetId, scope: z.enum(['selection', 'workbook']).optional().describe('默认selection沿用选中行；需要同表前期对照时显式用workbook扩大行范围，始终保留用户筛选') }
type Selector = { sheetId?: string; fileId?: string; referenceId?: string; scope?: 'selection' | 'workbook' }
const scopeKey = (context: DataContext) => JSON.stringify([context.fileId, context.sheetId, context.range ?? '', context.filters ?? [], context.rowIds ?? [], context.revision ?? ''])
const a1Range = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/).max(26)

function sampleRows(page: SheetPage, maxRows: number) {
  const columns = page.columns.slice(0, 50)
  const sampleCap = Math.min(maxRows, Math.floor(180 / Math.max(1, columns.length)))
  const rows = page.rows.slice(0, sampleCap).map((row) => ({
    excelRow: row.excelRow,
    values: Object.fromEntries(columns.map(({ id }) => [id, shorten(row.values[id] ?? null)])),
  }))
  return { columns, rows }
}

function shorten(value: CellValue) {
  return typeof value === 'string' ? value.slice(0, 180) : value
}

export async function createDataTools(store: WorkbookStore, context: DataContext | DataContext[], signal: AbortSignal, emit: (event: ChatEvent) => void, references: ContextReference[] = []) {
  const contexts = Array.isArray(context) ? context : [context]
  const tableRefs = references.filter((reference) => reference.kind === 'table')
  const scopes = [
    ...tableRefs.map((reference) => ({ id: reference.id, context: { ...reference.context, revision: reference.revision ?? reference.context.revision } })),
    ...contexts.filter((entry, index) => contexts.findIndex((other) => scopeKey(other) === scopeKey(entry)) === index && !tableRefs.some((reference) => scopeKey({ ...reference.context, revision: reference.revision ?? reference.context.revision }) === scopeKey(entry))).map((entry, index) => ({ id: `context-${index + 1}`, context: entry })),
  ]
  const ids = new Set(scopes.map((entry) => entry.context.fileId))
  const workbooks = (await store.listWorkbooks()).filter((file) => ids.has(file.fileId))
  if (workbooks.length !== ids.size) throw new Error('引用的工作簿已找不到，请重新导入。')
  for (const { context } of scopes) if (!workbooks.find((file) => file.fileId === context.fileId)?.sheets.some((sheet) => sheet.sheetId === context.sheetId)) throw new Error('引用的工作表已找不到，请重新选择。')
  const resultCache = new Map<string, { result: QueryResult; comparison?: ChartComparison }>()
  const chartCache = new Map<string, string>()
  for (const reference of references) if (reference.kind === 'chart') resultCache.set(reference.resultId, { result: {
    resultId: reference.resultId, columns: reference.columns, rows: reference.rows, sources: reference.sources, scope: '用户选中的图表数据',
  } })

  function choose(input: Selector, extraColumns: string[] = []) {
    const explicit = input.referenceId ? scopes.find((entry) => entry.id === input.referenceId) : undefined
    if (input.referenceId && !explicit) throw new Error('找不到这个表格引用，请使用当前列表中的 referenceId。')
    const fileId = input.fileId ?? explicit?.context.fileId ?? scopes[0]?.context.fileId
    const workbook = workbooks.find((file) => file.fileId === fileId)
    if (!workbook) throw new Error('这份工作簿未加入当前对话，请先添加附件或数据引用。')
    if (explicit && explicit.context.fileId !== fileId) throw new Error('fileId 与引用不一致。')
    const matching = scopes.filter((entry) => entry.context.fileId === fileId && (!input.sheetId || entry.context.sheetId === input.sheetId))
    const chosen = explicit ?? matching[0]
    const selected = input.sheetId ?? chosen?.context.sheetId ?? workbook.sheets[0]?.sheetId
    if (!workbook.sheets.some((sheet) => sheet.sheetId === selected)) throw new Error('请先查看当前工作簿中的工作表。')
    if (explicit && selected !== explicit.context.sheetId) throw new Error('sheetId 与引用不一致。')
    if (!explicit && matching.filter((entry) => entry.context.sheetId === selected).length > 1) throw new Error('这张表有多段引用，请指定 referenceId，分别查询后比较。')
    const sourceScope = chosen?.context.sheetId === selected ? chosen.context : { fileId: workbook.fileId, sheetId: selected }
    const scope = input.scope === 'workbook' ? { ...sourceScope, range: undefined, rowIds: undefined } : sourceScope
    return { workbook, ref: { fileId: workbook.fileId, sheetId: selected }, scope, store: scopedWorkbookStore(store, scope, extraColumns) }
  }

  function tracked<Schema extends z.ZodObject>(
    name: string,
    description: string,
    schema: Schema,
    perform: (input: z.output<Schema>) => unknown | Promise<unknown>,
  ) {
    return tool(name, description, schema.shape, async (input) => {
      const call_id = randomUUID()
      emit({ type: 'tool_start', tool: name, call_id, input })
      try {
        signal.throwIfAborted()
        const result = await perform(schema.parse(input))
        signal.throwIfAborted()
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: true })
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } catch (error) {
        const result = { error: error instanceof Error ? error.message : '本地工具执行失败。' }
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: false })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true }
      }
    })
  }

  function registerResult(result: QueryResult, context: DataContext, columns: SheetPage['columns'], comparison?: ChartComparison, expanded = false) {
    result.scope = [expanded ? '已扩大至授权工作簿行范围，保留用户筛选' : '', describeFilters(columns, context.filters ?? []), context.range ? `引用范围 ${context.range}` : '', context.rowIds ? `仅选中 ${context.rowIds.length} 行` : '', result.scope ?? ''].filter(Boolean).join('；')
    resultCache.set(result.resultId, { result, comparison })
    return {
      resultId: result.resultId,
      columns: result.columns,
      rowCount: result.rows.length,
      sample: result.rows.slice(0, 12).map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [key, shorten(value)])),
      ),
      scope: result.scope,
      sources: result.sources.slice(0, 10), revisions: result.revisions,
    }
  }

  const tools = [
    tracked('describe_workbook', '列出当前对话授权工作簿和引用，查看表头和样例。用 fileId 选择文件，referenceId 选择多段引用。', z.object(selector), async (input) => {
      const chosen = choose(input)
      const page = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 6 })
      if (chosen.scope.revision && chosen.scope.revision !== page.revision) throw new Error('引用的数据已发生变化，请重新选择。')
      return {
        workbooks, references: scopes,
        fileName: chosen.workbook.fileName,
        sheets: chosen.workbook.sheets.slice(0, 50),
        sheet: page.sheet,
        ...sampleRows(page, 6),
        selectedRange: chosen.scope.range, filters: chosen.scope.filters, rowIds: chosen.scope.rowIds, scope: input.scope ?? 'selection',
      }
    }),
    tracked('read_range', '从当前工作簿读取一段 A1 范围。默认读当前工作表；省略 range 则读用户选区。返回适合核对的少量原始行，请用查询工具聚合大范围。', z.object({
      ...selector, range: a1Range.optional(),
    }), async (input) => {
      const chosen = choose(input)
      const range = input.range ?? chosen.scope.range
      if (!range) throw new Error('请指定要读取的单元格范围。')
      const page = await chosen.store.readRange({ ...chosen.ref, range })
      return { range, scope: input.scope === 'workbook' ? '已扩大至授权工作簿行范围，保留用户筛选' : '当前数据引用', rowCount: page.rows.length, columnCount: page.columns.length, filters: chosen.scope.filters, rowIds: chosen.scope.rowIds, revision: page.revision, ...sampleRows(page, 16) }
    }),
    tracked('query_table', '用列字母筛选分组、计数或求和，自动沿用引用范围、筛选和选中行。多文件用 fileId，多引用用 referenceId。', queryTableSchema.extend(selector), async (input) => {
      const chosen = choose(input, [...(input.groupBy ?? []), ...(input.filters ?? []).map((filter) => filter.columnId), ...(input.metric.op === 'sum' ? [input.metric.columnId] : [])])
      const { result, ...summary } = await queryTable(chosen.store, chosen.ref, { ...input, range: input.range ?? chosen.scope.range }, signal)
      const full = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 1 })
      return { ...registerResult(result, chosen.scope, full.columns, undefined, input.scope === 'workbook'), ...summary }
    }),
    tracked('compare_periods', '比较两段日期，自动沿用引用范围、筛选和选中行。多文件用 fileId，多引用用 referenceId。', comparePeriodsSchema.extend(selector), async (input) => {
      const chosen = choose(input, [input.dateColumnId, input.valueColumnId, ...(input.groupBy ? [input.groupBy] : []), ...(input.filters ?? []).map((filter) => filter.columnId)])
      const { result, comparison, grouped } = await comparePeriods(chosen.store, chosen.ref, input, signal)
      const full = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 1 })
      return { ...registerResult(result, chosen.scope, full.columns, comparison, input.scope === 'workbook'), comparison, grouped: grouped.slice(0, 25) }
    }),
    tracked('read_chart_reference', '读取用户选中的图表数据点。sources 只是出处，不能代表选中点，请用 rows 回答图表追问。', z.object({ referenceId: z.string().max(128), offset: z.int().min(0).default(0), limit: z.int().min(1).max(200).default(100) }), (input) => {
      const reference = references.find((entry) => entry.kind === 'chart' && entry.id === input.referenceId)
      if (!reference || reference.kind !== 'chart') throw new Error('找不到这个图表引用。')
      return { ...reference, rows: reference.rows.slice(input.offset, input.offset + input.limit), totalRows: reference.rows.length }
    }),
    tracked('create_chart', '基于本轮本机查询的 resultId 生成折线图或柱状图。xKey、yKey、seriesKey 使用结果列 key。周期趋势通常使用 date、value、period。', z.object({
      resultId: z.string().max(128),
      type: z.enum(['line', 'bar']),
      title: z.string().trim().min(1).max(100),
      xKey: z.string().max(128),
      yKey: z.string().max(128),
      seriesKey: z.string().max(128).optional(),
    }), (spec: ChartSpec) => {
      const saved = resultCache.get(spec.resultId)
      if (!saved) throw new Error('找不到本轮的查询结果，请先查询数据再生成图表。')
      const { result, comparison } = saved
      const points = collectChartPoints(result, spec)
      if (typeof points === 'string') throw new Error(points)
      const key = JSON.stringify(spec)
      let chartId = chartCache.get(key)
      if (!chartId) {
        chartId = randomUUID()
        chartCache.set(key, chartId)
        emit({ type: 'chart_ready', chart: { chartId, spec, result, comparison } })
      }
      return { chartId, title: spec.title }
    }),
  ]

  const promptContext = JSON.stringify({
    workbooks, references: scopes,
    charts: references.filter((entry) => entry.kind === 'chart').map((entry) => ({ ...entry, totalRows: entry.rows.length, rows: entry.rows.slice(0, 12) })),
  })
  return { tools, promptContext }
}
