import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

assert.ok(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN, 'Configure model credentials for the live feature test.')
const root = resolve(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), '店知 agent live-'))
const profile = join(temporary, '应用数据')
const output = join(root, 'output', 'agent-live')
await Promise.all([mkdir(profile), mkdir(output, { recursive: true })])
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const evidence = []
const webOnly = process.argv.includes('--web-only')
const errors = []
let app

async function send(page, message, options = {}) {
  await page.evaluate(({ message, options }) => window.shopDesktop.send(crypto.randomUUID(), message, undefined, options), { message, options })
  const snapshot = await page.evaluate(() => window.shopDesktop.history())
  const turn = snapshot.current.turns.at(-1)
  assert.equal(turn.error, undefined)
  assert.equal(turn.finished, true)
  return { turn, snapshot }
}
async function waitUntil(check, timeout = 180_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('Timed out waiting for live task evidence')
}
async function waitForRun(page, id) {
  let run
  await waitUntil(async () => {
    run = await page.evaluate(async (id) => (await window.shopDesktop.tasks.runs()).find((run) => run.id === id), id)
    return run && !['queued', 'running'].includes(run.status)
  })
  return run
}

try {
  app = await _electron.launch({ executablePath: electron, args: [root, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'], env, timeout: 30_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => window.shopDesktop?.attachments && window.shopDesktop?.tasks)
  if (!webOnly) {
  const nonce = String(randomInt(1000, 9999))
  const png = await app.evaluate(async ({ BrowserWindow }, nonce) => {
    const fixture = new BrowserWindow({ show: false, width: 600, height: 300, webPreferences: { contextIsolation: true, sandbox: true } })
    try {
      await fixture.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="margin:0;background:white;color:black;display:flex;align-items:center;justify-content:center;height:100vh;font: bold 120px sans-serif;letter-spacing:20px">${nonce}</body>`))
      return (await fixture.webContents.capturePage()).toPNG().toString('base64')
    } finally { fixture.destroy() }
  }, nonce)
  await writeFile(join(output, 'vision-input.png'), Buffer.from(png, 'base64'))
  const image = await page.evaluate((data) => window.shopDesktop.attachments.add({ name: '参考图.png', mimeType: 'image/png', data }), png)
  const vision = await send(page, '只读出这张图片中的四位数字。请不要调用工具。', { attachmentIds: [image.id], references: [], webEnabled: false })
  assert.match(vision.turn.answer.replace(/\s/g, ''), new RegExp(nonce))
  evidence.push({ check: 'vision', passed: true, answer: vision.turn.answer, tools: vision.turn.tools.map(({ tool, ok }) => ({ tool, ok })) })
  console.log('PASS: model read randomly generated digits from actual image pixels')

  await page.evaluate(() => window.shopDesktop.reset())
  const search = await send(page, '请调用 WebSearch 搜索 Claude Agent SDK WebSearch WebFetch 官方文档。只需列出一个官方来源链接和一句概述，避免调用 WebFetch 或 Bash。', { references: [], attachmentIds: [], webEnabled: true })
  assert.ok(search.turn.tools.some((tool) => tool.tool === 'WebSearch' && tool.ok === true), 'Native WebSearch should actually execute successfully')
  assert.match(search.turn.answer, /https:\/\//)
  evidence.push({ check: 'websearch', passed: true, answer: search.turn.answer, tools: search.turn.tools.map(({ tool, ok }) => ({ tool, ok })) })
  console.log('PASS: native SDK WebSearch executed and produced a source link')
  }

  await page.evaluate(() => window.shopDesktop.reset())
  const fetch = await send(page, '请必须使用原生 WebFetch 读取 https://ui.shadcn.com/docs/components/radix/button.md ，只回复该组件的名称与一个用法。不要调用 WebSearch 或 Bash。', { references: [], attachmentIds: [], webEnabled: true })
  const fetchCall = fetch.turn.tools.find((tool) => tool.tool === 'WebFetch' && tool.ok)
  assert.ok(fetchCall, 'WebFetch must pass the original domain preflight with the desktop network environment: ' + JSON.stringify(fetch.turn.tools.find((tool) => tool.tool === 'WebFetch')?.result).slice(0, 1500))
  evidence.push({ check: 'webfetch-system-proxy', passed: true, answer: fetch.turn.answer, tools: fetch.turn.tools.map(({ tool, ok }) => ({ tool, ok })) })
  console.log('PASS: desktop inherited the existing system proxy and native WebFetch read the shadcn documentation')

  if (!webOnly) {
  await page.evaluate(() => window.shopDesktop.reset())
  const bytes = await readFile(join(root, 'docs', 'fixtures', 'shop-sales-test.xlsx'))
  const pending = await page.evaluate((data) => window.shopDesktop.attachments.add({ name: '经营数据.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data }), bytes.toString('base64'))
  const workbook = await page.evaluate(({ id, sheets }) => window.shopDesktop.attachments.confirmWorkbook(id, sheets), {
    id: pending.id, sheets: pending.preview.sheets.map(({ sheetId, headerRow }) => ({ sheetId, headerRow })),
  })
  const excel = await send(page, '请先用 describe_workbook 查看工作表，再用 compare_periods 比较销售明细中冰拿铁2026-11-20至11-26相对2026-11-13至11-19的售出杯数，按点单渠道拆分减量。请生成每日销量趋势图，再简短报告杯数与外卖贡献的减量。', { references: [], attachmentIds: [workbook.id], webEnabled: false })
  const comparison = excel.turn.tools.find((tool) => tool.tool === 'compare_periods' && tool.ok)
  assert.ok(comparison, 'Model should use the real period comparison tool')
  assert.equal(comparison.result.comparison.baseline.total, 362)
  assert.equal(comparison.result.comparison.current.total, 266)
  assert.equal(comparison.result.grouped.find((group) => group.group === '外卖').absoluteChange, -76)
  assert.ok(excel.turn.charts?.length)
  evidence.push({ check: 'excel', passed: true, answer: excel.turn.answer, comparison: comparison.result.comparison, tools: excel.turn.tools.map(({ tool, ok }) => ({ tool, ok })), charts: excel.turn.charts.length })
  console.log('PASS: chat Excel import produced verified 362→266 cups, delivery -76, and a real chart')

  const beforeTask = await page.evaluate(() => window.shopDesktop.history())
  const task = await page.evaluate(() => window.shopDesktop.tasks.save({
    title: '后台执行目录验证', prompt: '请用 Bash 调用 Node.js 将数字 47 写到 outputs/task-proof.txt，读回确认，最后只回复执行结果。文件内容必须只有 47。',
    workspaceId: 'default', schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: false, notifyOnFinish: false, webEnabled: false,
  }))
  const queued = await page.evaluate((id) => window.shopDesktop.tasks.runNow(id), task.id)
  const run = await waitForRun(page, queued.id)
  assert.equal(run.status, 'succeeded', run.error)
  const runDirectory = join(profile, 'workspace', '.shop-assistant', 'tasks', task.id, run.id)
  assert.equal((await readFile(join(runDirectory, 'outputs', 'task-proof.txt'), 'utf8')).trim(), '47')
  assert.deepEqual(await page.evaluate(() => window.shopDesktop.history()), beforeTask)
  evidence.push({ check: 'task-isolation', passed: true, status: run.status, output: run.output, tools: run.tools.map(({ tool, ok }) => ({ tool, ok })) })
  console.log('PASS: real scheduled Agent and Bash used their own directory without altering the open chat')

  const cancelTask = await page.evaluate(() => window.shopDesktop.tasks.save({
    title: '后台取消进程验证',
    prompt: '只调用 Bash 执行一次 Node.js 脚本：先将当前 Node 进程 pid 写入当前目录 outputs/started.json（先创建outputs），然后使用 setTimeout 等待60秒，结束时写 outputs/should-not-exist.txt。必须同步等待这个命令，不能放后台。不要做其他操作。',
    workspaceId: 'default', schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: false, notifyOnFinish: false, webEnabled: false,
  }))
  const cancelRun = await page.evaluate((id) => window.shopDesktop.tasks.runNow(id), cancelTask.id)
  const cancelDirectory = join(profile, 'workspace', '.shop-assistant', 'tasks', cancelTask.id, cancelRun.id)
  let pid
  await waitUntil(async () => {
    try { pid = Number((await readFile(join(cancelDirectory, 'outputs', 'started.json'), 'utf8')).replace(/[^0-9]/g, '')); return pid > 0 }
    catch { return false }
  })
  await page.evaluate((id) => window.shopDesktop.tasks.cancel(id), cancelRun.id)
  const cancelled = await waitForRun(page, cancelRun.id)
  assert.equal(cancelled.status, 'cancelled')
  await waitUntil(async () => { try { process.kill(pid, 0); return false } catch { return true } }, 15_000)
  await assert.rejects(readFile(join(cancelDirectory, 'outputs', 'should-not-exist.txt')))
  assert.deepEqual(await page.evaluate(() => window.shopDesktop.history()), beforeTask)
  evidence.push({ check: 'task-cancel-process', passed: true, status: cancelled.status, childProcessExited: true })
  console.log('PASS: cancelling a background task terminated its real command process and preserved the chat')
  }
  assert.deepEqual(errors, [])
  await writeFile(join(output, webOnly ? 'network-verification.json' : 'verification.json'), JSON.stringify({ date: new Date().toISOString(), evidence, rendererErrors: errors }, null, 2))
} finally {
  await app?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')))
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
