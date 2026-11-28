import { matchesFilters } from './sheet-filters.js'
import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { collectChartPoints } from './chart-points.js'
import {
  comparePeriods, comparePeriodsSchema, queryTable, queryTableSchema,
} from './data-analysis.mjs'
import type {
  CellValue, ChartComparison, ChartSpec, DataContext, QueryResult, SheetPage, WorkbookStore,
} from './data-contract.js'
import type { ChatEvent } from './protocol.js'

const sheetId = z.string().max(128).optional()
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

export async function createDataTools(store: WorkbookStore, context: DataContext, signal: AbortSignal, emit: (event: ChatEvent) => void) {
  const workbook = (await store.listWorkbooks()).find((file) => file.fileId === context.fileId)
  if (!workbook) throw new Error('这份工作簿已找不到，请在经营数据中重新导入。')
  const currentSheet = workbook.sheets.find((sheet) => sheet.sheetId === context.sheetId)
  if (!currentSheet) throw new Error('这张工作表已找不到，请切换工作表。')
  const resultCache = new Map<string, { result: QueryResult; comparison?: ChartComparison }>()
  const chartCache = new Map<string, string>()

  function chooseSheet(requested?: string) {
    const selected = requested ?? currentSheet!.sheetId
    if (!workbook!.sheets.some((sheet) => sheet.sheetId === selected)) throw new Error('请先查看当前工作簿中的工作表。')
    return { fileId: context.fileId, sheetId: selected }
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

  function withContext<T extends { sheetId?: string; filters?: import('./data-contract.js').SheetFilter[]; range?: string }>(input: T): T {
    if (input.sheetId && input.sheetId !== context.sheetId) return input
    return { ...input, range: input.range ?? context.range, filters: [...(context.filters ?? []), ...(input.filters ?? [])] }
  }

  function registerResult(result: QueryResult, comparison?: ChartComparison) {
    resultCache.set(result.resultId, { result, comparison })
    return {
      resultId: result.resultId,
      columns: result.columns,
      rowCount: result.rows.length,
      sample: result.rows.slice(0, 12).map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [key, shorten(value)])),
      ),
      scope: result.scope,
      sources: result.sources.slice(0, 10).map((source) => source.range),
    }
  }

  const tools = [
    tracked('describe_workbook', '列出当前工作簿中的工作表，并查看目标表的表头、列字母、类型和少量样例。', z.object({ sheetId }), async (input) => {
      const page = await store.readSheetPage({ ...chooseSheet(input.sheetId), offset: 0, limit: 6 })
      return {
        fileName: workbook.fileName,
        sheets: workbook.sheets.slice(0, 50),
        sheet: page.sheet,
        ...sampleRows(page, 6),
        selectedRange: context.range,
      }
    }),
    tracked('read_range', '从当前工作簿读取一段 A1 范围。默认读当前工作表；省略 range 则读用户选区。返回适合核对的少量原始行，请用查询工具聚合大范围。', z.object({
      sheetId, range: a1Range.optional(),
    }), async (input) => {
      const range = input.range ?? (input.sheetId === undefined || input.sheetId === context.sheetId ? context.range : undefined)
      if (!range) throw new Error('请指定要读取的单元格范围。')
      const page = await store.readRange({ ...chooseSheet(input.sheetId), range })
      let scoped = page
      if ((!input.sheetId || input.sheetId === context.sheetId) && context.filters?.length && page.rows.length) {
        let fullRows = page.rows
        if (context.filters.some((filter) => !page.columns.some((column) => column.id === filter.columnId))) {
          let lastColumn = ''
          for (let n = page.sheet.columnCount; n > 0; n = Math.floor((n - 1) / 26)) lastColumn = String.fromCharCode(65 + (n - 1) % 26) + lastColumn
          fullRows = (await store.readRange({ ...chooseSheet(input.sheetId), range: `A${page.rows[0].excelRow}:${lastColumn}${page.rows.at(-1)!.excelRow}` })).rows
        }
        const visible = new Set(fullRows.filter((row) => matchesFilters(row, context.filters)).map((row) => row.excelRow))
        scoped = { ...page, rows: page.rows.filter((row) => visible.has(row.excelRow)) }
      }
      const sample = sampleRows(scoped, 16)
      return { range, rowCount: scoped.rows.length, columnCount: page.columns.length, filters: context.filters, ...sample }
    }),
    tracked('query_table', '用列字母筛选并分组。支持记录数或数值求和，可选 A1 范围和排序。返回本机结果 ID 和少量样例。', queryTableSchema, async (input) => {
      const { result, ...summary } = await queryTable(store, chooseSheet(input.sheetId), withContext(input), signal)
      return { ...registerResult(result), ...summary }
    }),
    tracked('compare_periods', '对指定日期列与数值列比较两段含端点的日期区间。可按列筛选和按一个维度拆分。返回覆盖、差值、变化率和每日趋势的结果 ID。', comparePeriodsSchema, async (input) => {
      const { result, comparison, grouped } = await comparePeriods(store, chooseSheet(input.sheetId), withContext(input), signal)
      return { ...registerResult(result, comparison), comparison, grouped: grouped.slice(0, 25) }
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
    file: workbook.fileName,
    sheet: currentSheet.name,
    sheetId: currentSheet.sheetId,
    range: context.range,
    filters: context.filters,
  })
  return { tools, promptContext }
}
