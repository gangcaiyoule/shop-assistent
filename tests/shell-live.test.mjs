import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'

async function setup(t) {
  assert.ok(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN, 'Live tests require configured model credentials.')
  const profile = await mkdtemp(join(tmpdir(), '店知 shell test-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
  const workspace = join(profile, 'workspace')
  await mkdir(workspace, { recursive: true })
  const configDir = join(profile, 'agent-profile')
  await mkdir(configDir, { recursive: true })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Live test timed out')), 180_000)
  t.after(() => clearTimeout(timer))
  const turn = { question: '', answer: '', tools: [], finished: false }
  return { workspace, configDir, controller, previous: [], turn, emit: (event) => applyEvent(turn, event) }
}

test('live SDK: actual Bash failure, Write, successful retry, Read and session continuation', { timeout: 240_000 }, async (t) => {
  const state = await setup(t)
  const sessionId = await runAgent({ ...state, message: [
    '这是本机工具联调，请严格按顺序执行，不要省略故障步骤：',
    '1. 用 Bash 执行 printf "expected-test-failure" >&2; exit 7，观察失败。',
    `2. 用 Write 在 ${JSON.stringify(join(state.workspace, 'sum.cjs'))} 写入 Node 脚本：将 19+23 的值写入 outputs/结果.txt（UTF-8），并在 stdout 打印 SHELL_SMOKE_OK:42。`,
    '3. 用 Bash 在当前工作目录执行 node sum.cjs，确认成功。',
    `4. 用 Read 读取 ${JSON.stringify(join(state.workspace, 'outputs', '结果.txt'))}，最后回复“验证完成：42”。`,
  ].join('\n') })
  assert.equal((await readFile(join(state.workspace, 'outputs', '结果.txt'), 'utf8')).trim(), '42')
  assert.ok(state.turn.tools.some((call) => call.tool === 'Bash' && call.ok === false), 'expected a real failed shell call')
  assert.ok(state.turn.tools.some((call) => call.tool === 'Bash' && call.ok === true && JSON.stringify(call.result).includes('SHELL_SMOKE_OK:42')))
  assert.ok(state.turn.tools.some((call) => call.tool === 'Write' && call.ok === true))
  assert.ok(state.turn.tools.some((call) => call.tool === 'Read' && call.ok === true))
  assert.match(state.turn.answer, /验证完成[：:]\s*42/)
  assert.equal(state.turn.parts.at(-1).type, 'text')
  assert.ok(state.turn.tools.every((call) => call.result !== undefined))
  assert.equal(state.turn.parts[0].type, 'text', 'multi-step tasks explain the next work before calling tools')
  const firstTool = state.turn.parts.findIndex((part) => part.type === 'tool')
  const lastTool = state.turn.parts.findLastIndex((part) => part.type === 'tool')
  assert.ok(state.turn.parts.some((part, index) => part.type === 'text' && part.text.trim() && index > firstTool && index < lastTool), 'report a real intermediate result or recovery step before the remaining tools')
  console.log('Live tools:', state.turn.tools.map(({ tool, ok }) => ({ tool, ok })))
  console.log('Live progress:', state.turn.parts.filter((part) => part.type === 'text').map((part) => part.text.trim()))
  const resumed = await runAgent({ ...state, sessionId, message: '继续上一轮，用 Bash 重新读取 outputs/结果.txt 并计算该值乘 2，只回复最后结果。' })
  assert.equal(resumed, sessionId)
  assert.match(state.turn.answer, /84/)
})

test('live SDK: cancelling a running Bash command stops its child before a delayed write', { timeout: 240_000 }, async (t) => {
  const state = await setup(t)
  const started = join(state.workspace, 'outputs', 'started.txt')
  const unwanted = join(state.workspace, 'outputs', 'late.txt')
  const run = runAgent({ ...state, message: [
    '这是停止命令联调。只调用一次 Bash 执行以下命令，timeout 设置为 120000，等待它结束；不要后台运行：',
    `node -e "const fs=require('fs');fs.writeFileSync('outputs/started.txt',String(process.pid));setTimeout(()=>fs.writeFileSync('outputs/late.txt','unexpected'),20000)"`,
  ].join('\n') })
  // Attach the rejection handler immediately; cancellation may settle during polling.
  const settled = run.then(() => ({ ok: true }), (error) => ({ ok: false, error }))
  for (let i = 0; i < 600; i++) {
    if (await access(started).then(() => true, () => false)) break
    await delay(200)
  }
  await access(started)
  const pid = Number(await readFile(started, 'utf8'))
  const cancelledAt = Date.now()
  state.controller.abort(new Error('已停止回复。'))
  const outcome = await settled
  assert.equal(outcome.ok, false)
  assert.ok(Date.now() - cancelledAt < 15_000, 'abort should return promptly')
  await delay(1500)
  assert.throws(() => process.kill(pid, 0), 'Bash child process must no longer be alive')
  await assert.rejects(access(unwanted))
})

test('live SDK: workbook snapshot is readable by Shell while existing MCP queries and charts still work', { timeout: 240_000 }, async (t) => {
  const state = await setup(t)
  const profile = join(state.workspace, '..')
  const store = createWorkbookStore(profile)
  const preview = await store.pickWorkbook('docs/fixtures/shop-sales-test.xlsx')
  const summary = await store.commitImport({ previewId: preview.previewId, sheets: preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.suggestedHeaderRow ?? sheet.headerRow })) })
  const context = {
    fileId: summary.fileId, sheetId: summary.sheets[0].sheetId, range: 'A4:G34',
    filters: [{ columnId: 'A', op: 'eq', value: '2026-11-13' }],
  }
  const workbookPath = join(profile, 'workbooks', summary.fileId, 'workbook.xlsx')
  const original = await readFile(workbookPath)
  await runAgent({ ...state, data: { store, context, workbookPath }, message: [
    '这是工作簿与 Shell 联调，请完成三项：',
    '1. 调用 describe_workbook 核对工作表。',
    '2. 用 Bash 运行 Python 标准库 zipfile/xml 脚本，读取 inputPath 的 xl/workbook.xml，打印工作表名以及 XLSX_SHELL_OK，不要改写这个文件。',
    '3. 用 query_table 按 B 列分组、F 列求和，沿用当前筛选条件。再用该结果的 resultId 调用 create_chart 画柱状图。最后报告本次筛选的销售额合计。',
  ].join('\n') })
  const inputRuns = await readdir(join(state.workspace, 'inputs'))
  assert.equal(inputRuns.length, 1)
  assert.deepEqual(await readFile(join(state.workspace, 'inputs', inputRuns[0], `${summary.fileId}.xlsx`)), original)
  assert.deepEqual(await readFile(workbookPath), original)
  assert.ok(state.turn.tools.some((call) => call.tool === 'Bash' && call.ok && JSON.stringify(call.result).includes('XLSX_SHELL_OK')))
  assert.ok(state.turn.tools.some((call) => call.tool === 'query_table' && call.ok))
  assert.equal(state.turn.charts.length, 1)
  assert.equal(state.turn.charts[0].result.rows.reduce((sum, row) => sum + row.value, 0), 1370)
  assert.match(state.turn.answer.replaceAll(',', ''), /1370/)
})
