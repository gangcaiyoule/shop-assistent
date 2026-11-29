import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createAttachmentStore } from '../desktop-dist/attachment-store.mjs'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { createArtifactTools } from '../desktop-dist/artifact-tools.mjs'
import { chartMetrics, validateChartSpec } from '../desktop-dist/chart-spec.js'

const configured = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
const metrics = (chart) => chartMetrics(chart.spec).map((metric) => ({ ...metric, unit: metric.unit ?? chart.result.columns.find((column) => column.key === metric.yKey)?.unit ?? '' }))

test('live SDK autonomously publishes four advanced interactive Excel charts from a natural language request', { skip: !configured, timeout: 210_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'shop-advanced-chart-live-'))
  const workspace = join(profile, 'workspace'), configDir = join(profile, 'agent-profile')
  await mkdir(workspace); await mkdir(configDir)
  const workbooks = createWorkbookStore(profile), attachments = createAttachmentStore(profile, workbooks), artifacts = createArtifactStore(profile)
  const scope = { workspaceId: 'advanced-live', conversationId: randomUUID(), runId: randomUUID() }
  const report = { startedAt: new Date().toISOString(), roundCount: 1, status: 'running', requiredChartsPassed: false, recoveredAuxiliaryScriptError: null, checks: {}, tools: [], chartPayloads: [] }
  async function saveEvidence() {
    if (!process.env.SHOP_ADVANCED_LIVE_REPORT) return
    const path = resolve(process.env.SHOP_ADVANCED_LIVE_REPORT)
    await mkdir(join(path, '..'), { recursive: true })
    let json = JSON.stringify(report, null, 2)
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']) {
      const secret = process.env[name]
      if (secret && secret.length >= 8) json = json.split(secret).join('[REDACTED]')
    }
    await writeFile(path, json + '\n', 'utf8')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Advanced chart live verification reached its three-minute limit')), 180_000)
  t.after(async () => {
    clearTimeout(timer)
    report.finishedAt = new Date().toISOString()
    await saveEvidence()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  })
  const turn = { question: '', answer: '', tools: [], finished: false }
  try {
    const excel = await attachments.addFile(fileURLToPath(new URL('../docs/fixtures/shop-sales-test.xlsx', import.meta.url)))
    const available = await attachments.available([excel.id])
    assert.deepEqual(await workbooks.listWorkbooks(), [])
    const emit = (event) => {
      applyEvent(turn, event)
      report.tools = turn.tools
      report.chartPayloads = turn.charts ?? []
      if (event.type === 'tool_start' || event.type === 'tool_result') console.log(JSON.stringify({ phase: event.type, tool: event.tool, ...(event.type === 'tool_result' ? { ok: event.ok } : {}) }))
      if (event.type === 'chart_ready') console.log(JSON.stringify({ phase: 'chart_ready', title: event.chart.spec.title }))
    }
    const publishing = createArtifactTools({ store: artifacts, scope, cwd: workspace, allowedRoots: [workspace], emit, signal: controller.signal })
    // This is a user request, not a prescribed tool sequence. Tool names and schemas are absent.
    const request = [
      '请把我上传的Excel销售明细全表做成四张可交互的分析图表，并保存到应用的分析图表里：',
      '1. 日流水与日杯数：按日期汇总，杯数画柱，实收金额画折线，用双轴分别标杯、元。',
      '2. 冰拿铁分渠道日杯数：堂食和外卖堆叠柱，同一张图的右轴用折线显示外卖杯数占比，单位为百分比。',
      '3. 品项结构：金额、杯数分别放在两个横向条形面板里，每个面板清楚标元或杯。',
      '4. 渠道结构：金额占比、杯数占比、笔单价分别放在三个柱形面板里，前两项是百分比，笔单价是元。',
      '金额空白不要按标价推算，也不要补成0；聚合只能使用已知金额并说明缺失，或者在日趋势中留空。真实0销售要保留并与缺失区分。请注明数据来源和口径。',
      '我需要能在应用里查看和选点的交互图，不接受只保存PNG或只回复文件路径。请直接完成，不再问我确认。无需联网。',
    ].join('\n')
    await runAgent({ message: request, previous: [], workspace, configDir, controller, emit, webEnabled: false,
      references: [], attachments: await attachments.resolve([excel.id]), availableAttachments: available, workbooks, workbookIds: [],
      extraTools: publishing.tools, dataRegistry: publishing.registry,
    })
    turn.finished = true
    clearTimeout(timer)
    report.tools = turn.tools
    const charts = turn.charts ?? []
    // Keep the actual schema and data evidence even when a later assertion or optional tool fails.
    report.chartPayloads = charts
    report.charts = charts.map((chart) => ({ chartId: chart.chartId, title: chart.spec.title, type: chart.spec.type, orientation: chart.spec.orientation ?? 'vertical', panels: chart.spec.panels, series: metrics(chart), rows: chart.result.rows.length, sources: chart.result.sources }))
    const saved = await artifacts.list({ conversationId: scope.conversationId })
    report.publishedArtifacts = saved.map(({ id, kind, chartId, title }) => ({ id, kind, chartId, title }))
    report.persistedCharts = await Promise.all(saved.filter((artifact) => artifact.kind === 'chart').map(async (artifact) => ({ artifactId: artifact.id, payload: await artifacts.chart(artifact.id) })))
    report.status = 'verifying'
    await saveEvidence()
    assert.equal(charts.length, 4, 'Expected four real chart_ready events, not PNG replacements')
    assert.equal(saved.filter((artifact) => artifact.kind === 'chart').length, 4)
    assert.equal(saved.filter((artifact) => artifact.kind === 'image').length, 0)
    for (const chart of charts) assert.equal(validateChartSpec(chart.result, chart.spec), undefined)
    const day = charts.find((chart) => !chart.spec.panels?.length && metrics(chart).some((metric) => metric.type === 'bar') && metrics(chart).some((metric) => metric.type === 'line') && !metrics(chart).some((metric) => metric.stack))
    const channel = charts.find((chart) => metrics(chart).some((metric) => metric.stack) && metrics(chart).some((metric) => metric.type === 'line'))
    const item = charts.find((chart) => chart.spec.panels?.length === 2 && chart.spec.orientation === 'horizontal')
    const structure = charts.find((chart) => chart.spec.panels?.length === 3)
    assert.ok(day, 'Daily chart needs bar + line on two unit-aware axes')
    assert.ok(channel, 'Channel chart needs stacked bars and a ratio line')
    assert.ok(item, 'Item chart needs two horizontal panels')
    assert.ok(structure, 'Channel structure needs three panels')
    assert.deepEqual(new Set(metrics(day).map((metric) => metric.axis)), new Set(['left', 'right']))
    assert.deepEqual(new Set(metrics(day).map((metric) => metric.unit)), new Set(['杯', '元']))
    const channelBars = metrics(channel).filter((metric) => metric.type === 'bar')
    assert.ok(channelBars.length >= 2)
    assert.ok(channelBars.every((metric) => metric.stack && metric.stack === channelBars[0].stack && metric.unit === '杯'))
    assert.ok(metrics(channel).some((metric) => metric.type === 'line' && metric.axis === 'right' && /[%％]/.test(metric.unit)))
    assert.deepEqual(new Set(metrics(item).map((metric) => metric.unit)), new Set(['元', '杯']))
    assert.equal(new Set(metrics(item).map((metric) => metric.panelId)).size, 2)
    assert.equal(new Set(metrics(structure).map((metric) => metric.panelId)).size, 3)
    assert.equal(metrics(structure).filter((metric) => /[%％]/.test(metric.unit)).length, 2)
    assert.ok(metrics(structure).some((metric) => /^元(?:\/笔|\/单)?$/.test(metric.unit)))

    const source = await available[0].workbook.store.readSheetPage({ fileId: excel.id, sheetId: '1', offset: 0, limit: 200 })
    const knownAmounts = source.rows.reduce((sum, row) => sum + (typeof row.values.F === 'number' ? row.values.F : 0), 0)
    const sourceZeros = source.rows.filter((row) => row.values.D === 0 && row.values.F === 0)
    assert.equal(knownAmounts, 16836)
    assert.ok(sourceZeros.length > 0)
    const itemAmount = metrics(item).find((metric) => metric.unit === '元')
    assert.equal(item.result.rows.reduce((sum, row) => sum + (typeof row[itemAmount.yKey] === 'number' ? row[itemAmount.yKey] : 0), 0), knownAmounts, 'Missing money must not be imputed from quantity × list price')
    const dayAmount = metrics(day).find((metric) => metric.unit === '元')
    const dayCups = metrics(day).find((metric) => metric.unit === '杯')
    for (const row of day.result.rows) {
      const date = String(row[day.spec.xKey]).slice(0, 10)
      const records = source.rows.filter((source) => source.values.A === date)
      assert.ok(records.length, 'Daily labels must match actual source dates')
      const known = records.reduce((sum, source) => sum + (typeof source.values.F === 'number' ? source.values.F : 0), 0)
      assert.equal(row[dayCups.yKey], records.reduce((sum, source) => sum + (typeof source.values.D === 'number' ? source.values.D : 0), 0))
      if (records.every((source) => typeof source.values.F === 'number')) assert.equal(row[dayAmount.yKey], known)
      else assert.ok(row[dayAmount.yKey] === null || row[dayAmount.yKey] === known, 'Missing daily money must stay blank or be the known subtotal')
    }
    for (const artifact of saved.filter((artifact) => artifact.kind === 'chart')) assert.ok(await artifacts.chart(artifact.id))
    report.checks = { chartEvents: charts.length, persistentCharts: 4, schemaValid: true, failedTools: turn.tools.filter((call) => call.ok === false).length,
      dailyDualAxisUnits: ['杯', '元'], channelStackAndPercentAxis: true, horizontalItemPanels: 2, channelPanels: 3,
      knownAmountTotal: knownAmounts, amountImputation: false, sourceRealZeroRecords: sourceZeros.length,
    }
    report.answer = turn.answer
    report.requiredChartsPassed = true
    const lastChartTool = turn.tools.reduce((last, call, index) => ['create_chart', 'register_chart'].includes(call.tool) && call.ok === true ? index : last, -1)
    const failures = turn.tools.map((call, index) => ({ call, index })).filter(({ call }) => call.ok === false)
    report.recoveredAuxiliaryScriptError = failures.length ? failures.map(({ call, index }) => ({
      tool: call.tool, error: call.result, occurredAfterRequiredCharts: index > lastChartTool,
      subsequentSuccessfulBash: turn.tools.slice(index + 1).filter((next) => next.tool === 'Bash' && next.ok === true).length,
      filePublishedAfterRecovery: turn.tools.slice(index + 1).some((next) => next.tool === 'publish_file' && next.ok === true),
    })) : null
    await saveEvidence()
    assert.ok(failures.every(({ call, index }) => call.tool === 'Bash' && index > lastChartTool
      && turn.tools.slice(index + 1).some((next) => next.tool === 'Bash' && next.ok === true)
      && turn.tools.slice(index + 1).some((next) => next.tool === 'publish_file' && next.ok === true)), 'Any failed auxiliary script must occur after the required charts, recover successfully and publish its file')
    report.status = 'passed'
    console.log(JSON.stringify({ phase: 'advanced-verification-complete', checks: report.checks }))
  } catch (error) {
    report.status = 'failed'; report.error = error instanceof Error ? error.message : String(error)
    report.tools = turn.tools
    report.chartCount = turn.charts?.length ?? 0
    report.answer = turn.answer
    throw error
  }
})
