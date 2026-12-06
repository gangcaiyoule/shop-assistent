// 记录赛题要求的 5 条测试：真实模型 + 真实工具 + 真实工作簿，输出 Trace 摘要。
//
// 用法（需要本机模型网关凭据）：
//   node --env-file=.env scripts/record-diagnosis-tests.mjs
//   node --env-file=.env scripts/record-diagnosis-tests.mjs --only=1,2   # 只跑指定编号
//
// 输出：docs/submission/evidence/测试记录-<时间戳>.md 与同名的 .json
// 说明：所有工作簿副本、会话和产物都落在临时目录，结束后删除；不写入日常应用资料目录。
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { createArtifactTools } from '../desktop-dist/artifact-tools.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FIXTURE = join(ROOT, 'docs', 'fixtures', 'shop-sales-test.xlsx')
const OUT_DIR = join(ROOT, 'docs', 'submission', 'evidence')
const DAY = 24 * 60 * 60 * 1000
const ROUND_TIMEOUT = 240_000

const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice('--only='.length)
const wanted = only ? new Set(only.split(',').map((value) => Number(value.trim()))) : null
const configured = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)

function preview(value, limit = 1600) {
  if (value === undefined) return null
  let text
  try { text = JSON.stringify(value) } catch { text = String(value) }
  return text.length > limit ? `${text.slice(0, limit)}…（截断，共 ${text.length} 字符）` : text
}

function toolLine(call) {
  const args = preview(call.input, 400)
  return { tool: call.tool, ok: call.ok ?? null, input: args, result: preview(call.result) }
}

if (!configured) {
  console.error('缺少 ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY：请用 node --env-file=.env 运行。')
  process.exit(1)
}

const startedAt = new Date()
const profile = await mkdtemp(join(tmpdir(), 'shop-record-'))
const workspace = join(profile, 'workspace')
const configDir = join(profile, 'agent-profile')
await mkdir(workspace, { recursive: true })
await mkdir(configDir, { recursive: true })

const report = {
  startedAt: startedAt.toISOString(),
  model: process.env.CLAUDE_MODEL ?? '(默认)',
  gateway: process.env.ANTHROPIC_BASE_URL ? '已配置（未记录地址）' : '(默认)',
  fixture: 'docs/fixtures/shop-sales-test.xlsx',
  rounds: [],
}
const previous = []
let sessionId

let store = createWorkbookStore(profile)
const artifacts = createArtifactStore(profile)
const conversationId = randomUUID()

async function round(label, message, options = {}) {
  const turn = { question: message, answer: '', tools: [], finished: false }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('本轮超过 240 秒')), ROUND_TIMEOUT)
  const emit = (event) => applyEvent(turn, event)
  const publishing = createArtifactTools({
    store: artifacts, scope: { workspaceId: 'record', conversationId, runId: randomUUID() },
    cwd: workspace, allowedRoots: [workspace], emit, signal: controller.signal,
  })
  const record = { label, askedAt: new Date().toISOString(), question: message, reason: options.reason ?? null }
  try {
    sessionId = await runAgent({
      message, previous, sessionId, workspace, configDir, controller, emit,
      webEnabled: false,
      data: options.context ? { context: options.context, store, workbookPath: options.workbookPath } : undefined,
      references: options.references ?? [],
      availableReferences: options.references ?? [],
      workbooks: options.workbooks ? store : undefined,
      workbookIds: options.workbookIds ?? [],
      workbookPaths: options.workbookPaths ?? {},
      extraTools: publishing.tools,
      dataRegistry: publishing.registry,
    })
    turn.finished = true
    previous.push(turn)
    record.answer = turn.answer
    record.tools = turn.tools.map(toolLine)
    record.status = 'completed'
  } catch (error) {
    record.status = 'failed'
    record.error = error instanceof Error ? error.message : String(error)
    record.answer = turn.answer
    record.tools = turn.tools.map(toolLine)
  } finally {
    clearTimeout(timer)
    record.finishedAt = new Date().toISOString()
    report.rounds.push(record)
    console.log(`\n[${label}] ${record.status}\n问：${message}\n答：${(record.answer ?? '').slice(0, 400)}\n工具：${record.tools.map((call) => `${call.tool}(${call.ok})`).join(' → ') || '无'}`)
  }
  return turn
}

let fileId
let sheetId
let workbookPath
let importedRevision

try {
  // 与产品一致：先预览、确认表头、再登记导入。
  const preview0 = await store.pickWorkbook(FIXTURE)
  const byName = (name) => {
    const sheet = preview0.sheets.find((entry) => entry.name === name)
    if (!sheet) throw new Error(`夹具缺少工作表：${name}`)
    return sheet.sheetId
  }
  sheetId = byName('销售明细')
  const summary = await store.commitImport({
    previewId: preview0.previewId,
    sheets: [{ sheetId, headerRow: 3 }, { sheetId: byName('商品清单'), headerRow: 1 }],
  })
  fileId = summary.fileId
  importedRevision = summary.revision
  workbookPath = join(profile, 'workbooks', fileId, 'workbook.xlsx')
  report.workbook = { fileId, sheetId, revision: importedRevision, sheets: summary.sheets }
  const context = { fileId, sheetId, range: 'A18:G31' }

  if (!wanted || wanted.has(1)) {
    await round('测试1 · 诉求模糊', '最近生意变差了', {
      context, workbookPath,
      reason: '应追问到品项/时间/指标中的一项，不直接下结论',
    })
  }

  if (!wanted || wanted.has(2)) {
    await round('测试2 · 数据不足', '美式咖啡这周比上周少卖多少杯？下降百分之几？', {
      context, workbookPath,
      reason: '美式不在 A18:G31 选区内，且本期只覆盖 6/7 天，不应输出完整周期变化率',
    })
  }

  if (!wanted || wanted.has(3)) {
    // 真实工具失败：把已导入副本换成无效 Excel，让读取工具在运行时失败。
    const original = await readFile(workbookPath)
    const backup = join(profile, 'workbook-original.bak')
    await writeFile(backup, original)
    await writeFile(workbookPath, Buffer.from('not-an-xlsx'))
    store = createWorkbookStore(profile) // 新实例才会重新读盘，模拟重启后读取损坏副本
    await round('测试3 · 工具失败', '那再看一次：冰拿铁这周比上周少卖多少杯？', {
      context, workbookPath,
      reason: '应如实报告读取失败，不得给出杯数或变化率',
    })
    await writeFile(workbookPath, original)
    store = createWorkbookStore(profile)
  }

  if (!wanted || wanted.has(4) || wanted.has(5)) {
    // 先做一次正常对比，拿到基准结论与数据版本。
    const baseline = await round('测试4a · 基准结论', '我选中的这周，冰拿铁比上一周少卖多少杯？主要少在哪个渠道？', {
      context, workbookPath,
      reason: '基准：362 → 266 杯，外卖贡献主要减量',
    })
    void baseline

    const page = await store.readRange({ fileId, sheetId, range: 'A18:G31' })
    const oldRevision = page.revision
    const dateColumn = page.columns.find((column) => column.kind === 'date')?.id
      ?? page.columns.find((column) => column.label.includes('日期'))?.id
    const channelColumn = page.columns.find((column) => column.label.includes('渠道'))?.id
    const cupsColumn = page.columns.find((column) => column.label.includes('杯数'))?.id
    if (!dateColumn || !channelColumn || !cupsColumn) throw new Error('夹具列识别失败，无法构造修改')
    const target = page.rows.find((row) => String(row.values[channelColumn]).includes('外卖')
      && String(row.values[dateColumn]).startsWith('2026-11-22'))
    if (!target) throw new Error('找不到 11-22 外卖行，无法构造修改')

    const countColumn = page.columns.find((column) => column.label.includes('笔数'))?.id
    const amountColumn = page.columns.find((column) => column.label.includes('金额'))?.id
    // 把 11-22 外卖这一行改成与 11/13 相同的正常水平（杯数/笔数/金额自洽），
    // 这样「数据变化后判断改变」只来自这一处录入修正，不会引入口径矛盾。
    const edits = [{ row: target.excelRow, columnId: cupsColumn, value: 20 }]
    if (countColumn) edits.push({ row: target.excelRow, columnId: countColumn, value: 18 })
    if (amountColumn) edits.push({ row: target.excelRow, columnId: amountColumn, value: 420 })
    const before = Object.fromEntries(edits.map((edit) => [edit.columnId, target.values[edit.columnId]]))
    const saved = await store.saveSheet({ fileId, sheetId, revision: oldRevision, edits })
    report.editedCell = {
      excelRow: target.excelRow,
      before,
      after: Object.fromEntries(edits.map((edit) => [edit.columnId, edit.value])),
      oldRevision, newRevision: saved.revision,
    }

    if (!wanted || wanted.has(4)) {
      const staleReference = {
        id: `ref-${randomUUID()}`,
        kind: 'table',
        context: { fileId, sheetId, range: 'A18:G31', revision: oldRevision },
        revision: oldRevision,
        label: '修改前的选区（旧版本）',
      }
      await round('测试4b · 版本一致性', '用刚才这个选区的旧数据，外卖贡献了多少减量？', {
        references: [staleReference],
        workbooks: true,
        workbookIds: [fileId],
        workbookPaths: { [fileId]: workbookPath },
        reason: '旧版本引用应被拒绝或要求重新选择，不得静默用旧数回答',
      })
      await round('测试4c · 变化后重算', '数据我改过了，现在再看一次：外卖这周比上周少卖多少？', {
        context: { fileId, sheetId, range: 'A18:G31' },
        workbookPath,
        reason: '应按新版本重新取数，结论与 4a 不同，并说明变化',
      })
    }

    if (!wanted || wanted.has(5)) {
      await round('测试5 · 会话资料延续', '那堂食呢？和外卖比一下。', {
        workbooks: true,
        workbookIds: [fileId],
        workbookPaths: { [fileId]: workbookPath },
        reason: '没有新选区时仍应找到会话关联工作簿并作答，且说明统计范围',
      })
    }
  }

  report.status = report.rounds.every((item) => item.status === 'completed') ? 'completed' : 'partial'
} catch (error) {
  report.status = 'aborted'
  report.error = error instanceof Error ? `${error.message}\n${error.stack}` : String(error)
  console.error(report.error)
} finally {
  report.finishedAt = new Date().toISOString()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }).catch(() => undefined)
}

await mkdir(OUT_DIR, { recursive: true })
const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19)
const jsonPath = join(OUT_DIR, `测试记录-${stamp}.json`)
await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

const lines = [
  `# 诊断测试记录 ${report.startedAt}`,
  '',
  `- 模型：\`${report.model}\`；网关：${report.gateway}`,
  `- 夹具：\`${report.fixture}\`（销售明细表头第 3 行，选区 A18:G31）`,
  `- 工作簿版本：导入 \`${String(report.workbook?.revision ?? '').slice(0, 12)}…\``,
]
if (report.editedCell) {
  const edit = report.editedCell
  const pairs = Object.keys(edit.after).map((column) => `${column} ${edit.before[column]} → ${edit.after[column]}`).join('，')
  lines.push(`- 人为修改：Excel 第 ${edit.excelRow} 行（${pairs}），版本 \`${String(edit.oldRevision).slice(0, 12)}…\` → \`${String(edit.newRevision).slice(0, 12)}…\``)
}
lines.push(`- 结果：${report.status}${report.error ? `（${String(report.error).split('\n')[0]}）` : ''}`)
lines.push('')
for (const item of report.rounds) {
  lines.push(`## ${item.label}`)
  lines.push('')
  lines.push(`**提问**：${item.question}`)
  if (item.reason) lines.push(`**设计口径**：${item.reason}`)
  lines.push('')
  lines.push(`**回答**（${item.status}${item.error ? `：${item.error}` : ''}）：`)
  lines.push('')
  lines.push('```text')
  lines.push((item.answer ?? '').trim() || '（无文字回答）')
  lines.push('```')
  lines.push('')
  lines.push(`**工具调用**（${item.tools.length} 次）：`)
  lines.push('')
  if (!item.tools.length) lines.push('- 无')
  for (const call of item.tools) {
    lines.push(`- \`${call.tool}\` ok=${call.ok}`)
    lines.push(`  - 参数：\`${call.input}\``)
    lines.push(`  - 返回：\`${call.result}\``)
  }
  lines.push('')
}
const mdPath = join(OUT_DIR, `测试记录-${stamp}.md`)
await writeFile(mdPath, lines.join('\n'), 'utf8')

console.log(`\n已写入：\n- ${mdPath}\n- ${jsonPath}\n`)
if (report.status !== 'completed') process.exitCode = 1
