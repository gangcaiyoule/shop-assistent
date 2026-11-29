import { randomUUID } from 'node:crypto'
import { extname, resolve } from 'node:path'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { ArtifactScope } from './artifact-contract.js'
import type { CellValue, ChartPayload, ChartSpec, QueryResult } from './data-contract.js'
import type { ChatEvent } from './protocol.js'
import { chartSpecSchema, queryResultSchema, validateChartSpec } from './chart-spec.js'
import { MAX_DATASET_BYTES, readArtifactFile, type ArtifactStore } from './artifact-store.mjs'

type Options = {
  store: ArtifactStore; scope: ArtifactScope; cwd: string; allowedRoots: string[]
  emit: (event: ChatEvent) => void; signal?: AbortSignal
}
const pathSchema = z.string().min(1).max(4096)
const titleSchema = z.string().trim().min(1).max(240).optional()

function parseDelimited(text: string, delimiter: string) {
  const records: string[][] = []
  let row: string[] = [], field = '', quoted = false, afterQuote = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { field += '"'; index += 1 }
      else if (character === '"') { quoted = false; afterQuote = true }
      else field += character
    } else if (character === delimiter) { row.push(field); field = ''; afterQuote = false }
    else if (character === '\n' || character === '\r') {
      row.push(field); if (row.some((value) => value !== '')) records.push(row)
      row = []; field = ''; afterQuote = false
      if (character === '\r' && text[index + 1] === '\n') index += 1
      if (records.length > 10_001) throw new Error('登记数据不能超过 10000 行。')
    } else if (character === '"' && !field && !afterQuote) quoted = true
    else { if (afterQuote && character.trim()) throw new Error('CSV 引号后的内容无效。'); field += character }
  }
  if (quoted) throw new Error('CSV 的引号未闭合。')
  row.push(field); if (row.some((value) => value !== '')) records.push(row)
  const header = records.shift()
  if (!header?.length || header.length > 50 || !header.every((value) => value.trim())) throw new Error('CSV 第一行需为 1 至 50 个非空列名。')
  if (new Set(header).size !== header.length) throw new Error('CSV 列名不能重复。')
  if (records.some((record) => record.length !== header.length)) throw new Error('CSV 数据列数与表头不一致。')
  const value = (raw: string): CellValue => {
    if (raw === '') return null
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw.trim()) && Number.isFinite(Number(raw))) return Number(raw)
    return raw
  }
  const rows = records.map((record) => Object.fromEntries(header.map((name, index) => [name, value(record[index])])))
  const columns = header.map((name) => {
    const values = rows.map((row) => row[name]).filter((entry) => entry !== null)
    return { key: name, label: name, kind: values.length && values.every((entry) => typeof entry === 'number') ? 'number' as const
      : values.length && values.every((entry) => typeof entry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry)) ? 'date' as const : 'text' as const }
  })
  return { columns, rows, sources: [] }
}

/** Publishing is explicit: writing a path in assistant prose never creates an artifact. */
export function createArtifactTools({ store, scope, cwd, allowedRoots, emit, signal }: Options) {
  function tracked<Schema extends z.ZodObject>(name: string, description: string, schema: Schema, action: (input: z.output<Schema>) => Promise<unknown>) {
    return tool(name, description, schema.shape, async (input) => {
      const call_id = randomUUID()
      emit({ type: 'tool_start', tool: name, call_id, input })
      try {
        signal?.throwIfAborted()
        const result = await action(schema.parse(input))
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: true })
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } catch (error) {
        const result = { error: error instanceof Error ? error.message : '无法登记这个产物。' }
        emit({ type: 'tool_result', tool: name, call_id, input, result, ok: false })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true }
      }
    })
  }
  async function dataset(path: string) {
    const { bytes } = await readArtifactFile(resolve(cwd, path), MAX_DATASET_BYTES, allowedRoots)
    signal?.throwIfAborted()
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
    let decoded: unknown
    if (extname(path).toLowerCase() === '.csv' || extname(path).toLowerCase() === '.tsv') decoded = parseDelimited(text, extname(path).toLowerCase() === '.tsv' ? '\t' : ',')
    else {
      try { decoded = JSON.parse(text) } catch { throw new Error('数据文件不是有效 UTF-8 JSON、CSV 或 TSV。') }
    }
    if (!decoded || Array.isArray(decoded) || typeof decoded !== 'object') throw new Error('JSON 数据需包含 columns、rows 和 sources。')
    const result = queryResultSchema.parse({ sources: [], scope: '由脚本生成并登记的数据，统计范围由生成脚本确定。', ...decoded, resultId: randomUUID() })
    await store.saveResult(scope, result)
    return result
  }
  const registry = {
    saveResult: (result: QueryResult) => store.saveResult(scope, result),
    getResult: (resultId: string) => store.getResult(scope, resultId),
    async saveChart(payload: ChartPayload) {
      signal?.throwIfAborted()
      const artifact = await store.saveChart(scope, payload)
      emit({ type: 'artifact_ready', artifact })
      return artifact
    },
  }
  const publish = (kind?: 'image' | 'file') => async (input: { path: string; title?: string }) => {
    const artifact = await store.publishFile(scope, { path: resolve(cwd, input.path), title: input.title, kind }, { allowedRoots })
    emit({ type: 'artifact_ready', artifact })
    return { artifact, published: true }
  }
  const registerSchema = chartSpecSchema.omit({ resultId: true, yKey: true }).extend({
    resultId: z.string().min(1).max(128).optional(), dataPath: pathSchema.optional(), yKey: z.string().min(1).max(128).optional(),
  })
  const tools = [
    tracked('show_image', '把已生成的 PNG/JPEG/GIF/WebP 图片显示在对话里。先等待脚本完成，再传本次授权目录下的实际文件路径；只在登记成功后声称已展示。', z.object({ path: pathSchema, title: titleSchema }), publish('image')),
    tracked('publish_file', '发布已生成的图片、PDF、Excel、Word、PPT、CSV、JSON、Markdown、文本或ZIP，供用户预览、打开和另存。文件必须已存在于授权工作目录；仅回复路径不会发布。', z.object({ path: pathSchema, title: titleSchema }), publish()),
    tracked('register_dataset', '登记脚本产出的JSON/CSV/TSV数据供后续绘图。JSON格式为{columns:[{key,label,kind,unit?}],rows:[{key:value}],sources:[{fileId,sheetId,range}]}，CSV第一行为表头。最多10000行、50列、10MB。返回持久化resultId，可在同一对话后续轮次使用。', z.object({ path: pathSchema }), async (input) => {
      const result = await dataset(input.path)
      return { resultId: result.resultId, rowCount: result.rows.length, columns: result.columns, sources: result.sources }
    }),
    tracked('register_chart', '将已登记resultId或脚本dataPath生成可交互图表并保存至分析图表。type支持line/bar/combo；series可指定多个yKey、type、left/right轴、stack和panelId；orientation支持horizontal。不同单位用双轴或不同面板，不要把金额和数量放同一轴。', registerSchema, async (input) => {
      if (!!input.resultId === !!input.dataPath) throw new Error('请提供 resultId 或 dataPath 中的一项。')
      const result = input.dataPath ? await dataset(input.dataPath) : await registry.getResult(input.resultId!)
      if (!result) throw new Error('找不到当前对话或任务的已登记数据，请先调用 register_dataset。')
      const { dataPath: _dataPath, ...values } = input
      const spec = chartSpecSchema.parse({ ...values, resultId: result.resultId, yKey: input.yKey ?? input.series?.[0]?.yKey }) as ChartSpec
      const error = validateChartSpec(result, spec)
      if (error) throw new Error(error)
      const chart: ChartPayload = { chartId: randomUUID(), spec, result }
      const artifact = await registry.saveChart(chart)
      emit({ type: 'chart_ready', chart })
      return { artifact, chartId: chart.chartId, title: chart.spec.title, resultId: result.resultId }
    }),
  ]
  return { tools, registry, promptContext: '脚本生成的图片调用show_image，其他文件调用publish_file。交互图表先register_dataset登记JSON/CSV/TSV，再register_chart；只有工具成功才已发布，路径文字不会自动成为产物。登记结果可在同一对话继续使用，不复用其他门店或任务的数据。' }
}
