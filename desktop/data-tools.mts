import { describeFilters } from './sheet-filters.js'
import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { chartSpecSchema, validateChartSpec } from './chart-spec.js'
import { DataScopeError, scopedWorkbookStore } from './data-scope.mjs'
import type { ContextReference } from './context-contract.js'
import {
  comparePeriods, comparePeriodsSchema, queryTable, queryTableSchema,
} from './data-analysis.mjs'
import type {
  CellValue, ChartComparison, ChartPayload, ChartSpec, DataContext, QueryResult, SheetPage, WorkbookStore,
} from './data-contract.js'
import type { ChatEvent } from './protocol.js'

const selector = {
  sheetId: z.string().max(128).optional().describe('工作表 ID，可由 list_workbooks 或 describe_workbook 查询。默认使用指定引用的工作表，否则使用该文件第一张表。'),
  fileId: z.string().max(128).optional().describe('当前会话关联的工作簿 ID（包括 Excel 附件 ID），由 list_workbooks 返回。只有一个可用文件时可省略。'),
  referenceId: z.string().max(128).optional().describe('用户所选表格片段的 ID，由 list_references 返回。同表多片段时用它确定选区与筛选。'),
  scope: z.enum(['selection', 'workbook']).optional().describe('有本轮选区或显式referenceId时默认selection，保留所选行；无新选区时默认workbook使用会话关联文件。workbook可补取同表对照数据，仍保留当前引用筛选。'),
}
type Selector = { sheetId?: string; fileId?: string; referenceId?: string; scope?: 'selection' | 'workbook' }
const scopeKey = (context: DataContext) => JSON.stringify([context.fileId, context.sheetId, context.range ?? '', context.filters ?? [], context.rowIds ?? [], context.revision ?? ''])
const a1Range = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/).max(26)

export type DataResultRegistry = {
  saveResult(result: QueryResult): Promise<void>
  getResult(resultId: string): Promise<QueryResult | undefined>
  saveChart(payload: ChartPayload): Promise<unknown>
}
export type DataToolOptions = { workbookIds?: string[]; inputPaths?: Record<string, string>; registry?: DataResultRegistry; availableReferences?: ContextReference[] }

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

export async function createDataTools(store: WorkbookStore, context: DataContext | DataContext[], signal: AbortSignal, emit: (event: ChatEvent) => void, references: ContextReference[] = [], options: DataToolOptions = {}) {
  references = structuredClone(references)
  const contexts = Array.isArray(context) ? context : [context]
  const availableReferences = [...new Map([...(options.availableReferences ?? []), ...references].map((reference) => [reference.id, reference])).values()]
  const tableRefs = references.filter((reference) => reference.kind === 'table')
  const scopes = [
    ...tableRefs.map((reference) => ({ id: reference.id, context: { ...reference.context, revision: reference.revision ?? reference.context.revision } })),
    ...contexts.filter((entry, index) => contexts.findIndex((other) => scopeKey(other) === scopeKey(entry)) === index && !tableRefs.some((reference) => scopeKey({ ...reference.context, revision: reference.revision ?? reference.context.revision }) === scopeKey(entry))).map((entry, index) => ({ id: `context-${index + 1}`, context: entry })),
  ]
  const historicalScopes = availableReferences.flatMap((reference) => reference.kind === 'table' && !scopes.some((scope) => scope.id === reference.id) ? [{ id: reference.id, context: { ...reference.context, revision: reference.revision ?? reference.context.revision } }] : [])
  const ids = new Set([...scopes.map((entry) => entry.context.fileId), ...(options.workbookIds ?? [])])
  const workbooks = (await store.listWorkbooks()).filter((file) => ids.has(file.fileId))
  if (workbooks.length !== ids.size) throw new Error('引用的工作簿已找不到，请重新导入。')
  for (const { context } of scopes) if (!workbooks.find((file) => file.fileId === context.fileId)?.sheets.some((sheet) => sheet.sheetId === context.sheetId)) throw new Error('引用的工作表已找不到，请重新选择。')
  const resultCache = new Map<string, { result: QueryResult; comparison?: ChartComparison }>()
  const chartCache = new Map<string, string>()
  for (const reference of availableReferences) if (reference.kind === 'chart') resultCache.set(reference.resultId, { result: {
    resultId: reference.resultId, columns: reference.columns, rows: reference.rows, sources: reference.sources, scope: '用户选中的图表数据',
  } })

  function choose(input: Selector, extraColumns: string[] = []) {
    const explicit = input.referenceId ? [...scopes, ...historicalScopes].find((entry) => entry.id === input.referenceId) : undefined
    if (input.referenceId && !explicit) throw new Error('找不到这个表格引用，请使用当前列表中的 referenceId。')
    const fileId = input.fileId ?? explicit?.context.fileId ?? scopes[0]?.context.fileId ?? (workbooks.length === 1 ? workbooks[0].fileId : undefined)
    if (!fileId && workbooks.length > 1) throw new DataScopeError('AMBIGUOUS_WORKBOOK', '当前会话有多份工作簿，请用 fileId 选择。', { candidates: workbooks.map(({ fileId, fileName }) => ({ fileId, fileName })) })
    const workbook = workbooks.find((file) => file.fileId === fileId)
    if (!workbook) throw new Error('这份工作簿未加入当前对话，请先添加附件或数据引用。')
    if (explicit && explicit.context.fileId !== fileId) throw new Error('fileId 与引用不一致。')
    const matching = scopes.filter((entry) => entry.context.fileId === fileId && (!input.sheetId || entry.context.sheetId === input.sheetId))
    let chosen = explicit ?? matching[0]
    const selected = input.sheetId ?? chosen?.context.sheetId ?? workbook.sheets[0]?.sheetId
    if (!workbook.sheets.some((sheet) => sheet.sheetId === selected)) throw new Error('请先查看当前工作簿中的工作表。')
    if (explicit && selected !== explicit.context.sheetId) throw new Error('sheetId 与引用不一致。')
    const candidates = matching.filter((entry) => entry.context.sheetId === selected)
    const effectiveScope = input.scope ?? (explicit || candidates.length ? 'selection' : 'workbook')
    if (!explicit && candidates.length > 1) {
      const signatures = new Set(candidates.map(({ context }) => JSON.stringify([context.revision ?? '', (context.filters ?? []).map((filter) => JSON.stringify(filter)).sort()])))
      if (effectiveScope !== 'workbook' || signatures.size > 1) throw new DataScopeError('AMBIGUOUS_REFERENCE', effectiveScope === 'workbook' ? '同表引用的筛选或版本不同，请用 referenceId 选择需要沿用的范围。' : '这张表有多段引用，请指定 referenceId，分别查询后比较；整表分析可显式使用 scope=workbook。', {
        candidates: candidates.map(({ id, context }) => ({ referenceId: id, range: context.range, filters: context.filters, revision: context.revision })),
      })
      chosen = candidates[0]
    }
    const sourceScope = chosen?.context.sheetId === selected ? chosen.context : { fileId: workbook.fileId, sheetId: selected }
    const scope = effectiveScope === 'workbook' ? { ...sourceScope, range: undefined, rowIds: undefined } : sourceScope
    return { workbook, ref: { fileId: workbook.fileId, sheetId: selected }, scope, expanded: effectiveScope === 'workbook', store: scopedWorkbookStore(store, scope, extraColumns) }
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
        const result = { error: error instanceof Error ? error.message : '本地工具执行失败。', ...(error instanceof DataScopeError ? { code: error.code, details: error.details } : {}) }
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: false })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true }
      }
    })
  }

  async function registerResult(result: QueryResult, context: DataContext, columns: SheetPage['columns'], comparison?: ChartComparison, expanded = false) {
    result.scope = [expanded ? '已扩大至授权工作簿行范围，保留用户筛选' : '', describeFilters(columns, context.filters ?? []), context.range ? `引用范围 ${context.range}` : '', context.rowIds ? `仅选中 ${context.rowIds.length} 行` : '', result.scope ?? ''].filter(Boolean).join('；')
    resultCache.set(result.resultId, { result, comparison })
    await options.registry?.saveResult(result)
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
    tracked('list_workbooks', '发现当前会话可分析的工作簿，包括已关联经营数据与 Excel 聊天附件。返回 fileId、sheetId、表头行、尺寸、版本和脚本可直接读取的真实 inputPath；不会列出其它会话的资料。无资料时返回空列表。', z.object({}), () => ({ workbooks: workbooks.map((file) => ({ ...file, inputPath: options.inputPaths?.[file.fileId] ?? null })) })),
    tracked('list_references', '查看本轮与当前会话历史的表格片段/图表选点。current 标记本轮引用；历史片段不会自动变为本轮统计范围，可显式referenceId读取。表格返回范围/筛选/行号/版本，图表返回选中结果行数及少量样例。', z.object({}), () => ({ references: availableReferences.map((reference) => ({ ...(reference.kind === 'table' ? reference : { ...reference, rows: reference.rows.slice(0, 12), totalRows: reference.rows.length }), referenceId: reference.id, current: references.some((current) => current.id === reference.id) })), contexts: scopes })),
    tracked('describe_workbook', '查看指定工作簿的工作表、完整列字母/列名/数据类型与少量样例。表头已知时可直接使用读取、聚合或脚本工具，不必先调用本工具。', z.object(selector), async (input) => {
      const chosen = choose(input)
      const page = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 6 })
      if (chosen.scope.revision && chosen.scope.revision !== page.revision) throw new Error('引用的数据已发生变化，请重新选择。')
      return {
        workbooks, references: scopes,
        fileName: chosen.workbook.fileName,
        sheets: chosen.workbook.sheets.slice(0, 50),
        sheet: page.sheet,
        ...sampleRows(page, 6),
        selectedRange: chosen.scope.range, filters: chosen.scope.filters, rowIds: chosen.scope.rowIds, scope: chosen.expanded ? 'workbook' : 'selection',
      }
    }),
    tracked('read_range', '读取工作簿或 Excel 附件中的原始单元格。range 显式指定要看的列，可补读选中行的渠道/日期等相邻列；默认保留所选行和筛选。scope=workbook 允许补读对照期。返回真实范围、列说明、总行数与受限样例，不会把无交集误报成功。', z.object({
      ...selector, range: a1Range.optional().describe('A1 地址，例如 A4:G7；省略则读取引用范围。显式列范围可补读同一行的相邻列。'),
      includeColumns: z.array(z.string().regex(/^[A-Z]{1,3}$/)).max(50).optional().describe('额外需要补读的列字母，例如 ["G"] 获取渠道；保留用户选中行和筛选。'),
    }), async (input) => {
      const chosen = choose(input, input.includeColumns ?? [])
      const range = input.range ?? chosen.scope.range
      if (!range) throw new Error('请指定要读取的单元格范围。')
      const page = await chosen.store.readRange({ ...chosen.ref, range })
      return { range, selectedRange: chosen.scope.range, scope: chosen.expanded ? '授权工作簿行范围，保留当前引用筛选（如有）' : '当前数据引用的行范围；列按显式请求读取', rowCount: page.rows.length, columnCount: page.columns.length, filters: chosen.scope.filters, rowIds: chosen.scope.rowIds, revision: page.revision, ...sampleRows(page, 16) }
    }),
    tracked('query_table', '对原始行按列字母筛选/分组，计算记录数或数值求和；适合常见经营汇总。自动沿用选区/非连续行/用户筛选；也可用scope=workbook补取对照。返回真实resultId、列定义、少量结果样例和来源；复杂统计可直接使用脚本。', queryTableSchema.extend({ ...selector,
      range: queryTableSchema.shape.range.describe('可选A1数据范围，省略时使用当前引用范围或整张表。'),
      filters: queryTableSchema.shape.filters.describe('追加筛选条件数组：columnId列字母，op为eq/neq/gte/lte/contains/in，value为值或in列表；与用户原筛选同时生效。'),
      groupBy: queryTableSchema.shape.groupBy.describe('最多3个分组列字母；省略计算整体指标。需要的相邻分组列会按同一批选中行补读。'),
      metric: queryTableSchema.shape.metric.describe('指标：{op:"count"}计记录数，或{op:"sum",columnId:"F"}求数值和，缺失值不会当作0。'),
      sort: queryTableSchema.shape.sort.describe('group_asc按分组升序，value_desc按指标降序。'),
      limit: queryTableSchema.shape.limit.describe('返回分组结果上限1至366；matchedRows仍反映所有匹配源行。'),
    }), async (input) => {
      const chosen = choose(input, [...(input.groupBy ?? []), ...(input.filters ?? []).map((filter) => filter.columnId), ...(input.metric.op === 'sum' ? [input.metric.columnId] : [])])
      const { result, ...summary } = await queryTable(chosen.store, chosen.ref, { ...input, range: input.range ?? chosen.scope.range }, signal)
      const full = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 1 })
      return { ...await registerResult(result, chosen.scope, full.columns, undefined, chosen.expanded), ...summary }
    }),
    tracked('compare_periods', '对日期列和数值列比较两段包含端点的日期窗口，返回覆盖天数、总额、差值、变化率与每日趋势resultId。自动沿用用户筛选，缺天/缺值不会伪装成完整对比；需要选区外前期时显式scope=workbook。', comparePeriodsSchema.extend({ ...selector,
      dateColumnId: comparePeriodsSchema.shape.dateColumnId.describe('日期列字母，内容需YYYY-MM-DD。'),
      valueColumnId: comparePeriodsSchema.shape.valueColumnId.describe('需要求和比较的数值列字母，例如D杯数或F金额。'),
      baseline: comparePeriodsSchema.shape.baseline.describe('前期窗口{from,to}，YYYY-MM-DD，包含起止日期，1至366天。'),
      current: comparePeriodsSchema.shape.current.describe('本期窗口{from,to}，YYYY-MM-DD，包含起止日期，1至366天。'),
      filters: comparePeriodsSchema.shape.filters.describe('追加列筛选；保留用户原有筛选。'),
      groupBy: comparePeriodsSchema.shape.groupBy.describe('可选，按一个维度列字母拆分差异，例如B品项或G渠道。'),
    }), async (input) => {
      const chosen = choose(input, [input.dateColumnId, input.valueColumnId, ...(input.groupBy ? [input.groupBy] : []), ...(input.filters ?? []).map((filter) => filter.columnId)])
      const { result, comparison, grouped } = await comparePeriods(chosen.store, chosen.ref, input, signal)
      const full = await store.readSheetPage({ ...chosen.ref, offset: 0, limit: 1 })
      return { ...await registerResult(result, chosen.scope, full.columns, comparison, chosen.expanded), comparison, grouped: grouped.slice(0, 25) }
    }),
    tracked('read_chart_reference', '读取当前或历史图表引用中用户实际选中的数据行。sources只是出处，不能代表被选中的点；用返回rows回答图表追问，必要时分页。', z.object({ referenceId: z.string().max(128).describe('list_references返回的kind=chart引用ID。'), offset: z.int().min(0).default(0).describe('结果行起点，0开始。'), limit: z.int().min(1).max(200).default(100).describe('单次返回行数，1至200。') }), (input) => {
      const reference = availableReferences.find((entry) => entry.kind === 'chart' && entry.id === input.referenceId)
      if (!reference || reference.kind !== 'chart') throw new Error('找不到这个图表引用。')
      return { ...reference, rows: reference.rows.slice(input.offset, input.offset + input.limit), totalRows: reference.rows.length }
    }),
    tracked('create_chart', '从当前会话已登记的真实 resultId 发布可交互图表。支持line/bar/combo、series多指标及各自left/right轴/stack、horizontal方向和panels多面板；字段key取自结果列。简单场景用yKey，复杂场景用series。数据可来自查询工具或register_dataset登记的脚本结果，历史结果可继续使用。静态图片可用show_image。', chartSpecSchema.extend({
      resultId: chartSpecSchema.shape.resultId.describe('当前会话登记过的真实数据集ID，由query_table、compare_periods或register_dataset返回。'),
      type: chartSpecSchema.shape.type.describe('line折线，bar柱形，combo混合图（series中逐指标指定line/bar）。'),
      title: chartSpecSchema.shape.title.describe('面向用户的图表标题。'),
      xKey: chartSpecSchema.shape.xKey.describe('类别或日期列的key；横向条形图时仍表示类别维度。'),
      yKey: chartSpecSchema.shape.yKey.describe('默认数值列的key；有series时可填第一项yKey。'),
      seriesKey: chartSpecSchema.shape.seriesKey.describe('可选，将一列的不同值拆成系列，例如渠道或前期/本期。'),
      series: chartSpecSchema.shape.series.describe('可选，多指标数组：yKey、label、type(line/bar)、axis(left/right)、unit、stack(相同名堆叠)、panelId。不同单位应放不同轴或面板。'),
      orientation: chartSpecSchema.shape.orientation.describe('vertical默认，horizontal为横向条形等。'),
      panels: chartSpecSchema.shape.panels.describe('可选面板数组{id,title}，由series.panelId对应。'),
    }), async (spec: ChartSpec) => {
      let saved = resultCache.get(spec.resultId)
      if (!saved && options.registry) {
        const result = await options.registry.getResult(spec.resultId)
        if (result) saved = { result }
      }
      if (!saved) throw new Error('当前会话找不到这个 resultId。请查询数据，或先用 register_dataset 登记脚本计算的结构化结果。')
      const { result, comparison } = saved
      const issue = validateChartSpec(result, spec)
      if (issue) throw new Error(issue)
      const key = JSON.stringify(spec)
      let chartId = chartCache.get(key)
      if (!chartId) {
        chartId = randomUUID()
        const chart = { chartId, spec, result, comparison }
        await options.registry?.saveChart(chart)
        chartCache.set(key, chartId)
        emit({ type: 'chart_ready', chart })
      }
      return { chartId, title: spec.title }
    }),
  ]

  const promptContext = JSON.stringify({
    workbooks, references: scopes,
    charts: references.filter((entry) => entry.kind === 'chart').map((entry) => ({ ...entry, totalRows: entry.rows.length, rows: entry.rows.slice(0, 12) })),
  })
  async function addReferences(next: ContextReference[], nextStore: WorkbookStore) {
    signal.throwIfAborted()
    const nextIds = new Set([...workbooks.map((file) => file.fileId), ...next.flatMap((ref) => ref.kind === 'table' ? [ref.context.fileId] : ref.sources.map((source) => source.fileId))])
    const summaries = (await nextStore.listWorkbooks()).filter((file) => nextIds.has(file.fileId))
    if (summaries.length !== nextIds.size) throw new Error('引用的工作簿已找不到，请重新选择。')
    for (const ref of next) for (const source of ref.kind === 'table' ? [ref.context] : ref.sources) {
      const file = summaries.find((file) => file.fileId === source.fileId)
      if (!file?.sheets.some((sheet) => sheet.sheetId === source.sheetId)) throw new Error('引用的工作表已找不到，请重新选择。')
      if (ref.kind === 'table' && (ref.revision ?? ref.context.revision) && (ref.revision ?? ref.context.revision) !== file.revision) throw new Error('引用的数据已修改，请重新选择后提问。')
    }
    signal.throwIfAborted()
    store = nextStore
    workbooks.splice(0, workbooks.length, ...summaries)
    for (const ref of next) {
      const previous = references.findIndex((entry) => entry.id === ref.id)
      if (previous >= 0) references.splice(previous, 1)
      references.push(structuredClone(ref))
      const old = availableReferences.findIndex((entry) => entry.id === ref.id)
      if (old >= 0) availableReferences.splice(old, 1)
      availableReferences.push(structuredClone(ref))
      if (ref.kind === 'table') {
        const scope = { id: ref.id, context: { ...ref.context, revision: ref.revision ?? ref.context.revision } }
        const oldScope = scopes.findIndex((entry) => entry.id === ref.id)
        if (oldScope >= 0) scopes.splice(oldScope, 1)
        scopes.push(scope)
      } else resultCache.set(ref.resultId, { result: { resultId: ref.resultId, columns: ref.columns, rows: ref.rows, sources: ref.sources, scope: '用户选中的图表数据' } })
    }
    return JSON.stringify({ workbooks: summaries, references: next })
  }
  return { tools, promptContext, addReferences }
}
