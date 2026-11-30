import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'

assert.ok(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN, 'Set model credentials before running the desktop smoke test.')
const root = resolve(import.meta.dirname, '..')
const profile = await mkdtemp(join(tmpdir(), '店知 desktop shell-'))
const output = join(root, 'output', 'shell-smoke')
await mkdir(output, { recursive: true })
const store = createWorkbookStore(profile)
const preview = await store.pickWorkbook(join(root, 'docs', 'fixtures', 'shop-sales-test.xlsx'))
await store.commitImport({ previewId: preview.previewId, sheets: preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.suggestedHeaderRow ?? sheet.headerRow })) })
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app
const errors = []

async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root, `--user-data-dir=${profile}`], env, timeout: 30_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('textbox', { name: '经营问题' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="经营问题"]')?.disabled)
  return page
}

async function send(page, text) {
  await page.getByRole('textbox', { name: '经营问题' }).fill(text)
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
}

async function finished(page) {
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 180_000 })
}

async function noOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  assert.equal(overflow, false, 'window should not overflow horizontally')
}

async function waitForFile(path) {
  for (let i = 0; i < 600; i++) {
    if (await access(path).then(() => true, () => false)) return
    await delay(200)
  }
  throw new Error(`Timed out waiting for ${path}`)
}

try {
  let page = await launch()
  await send(page, '这是桌面 Shell 联调。请先用 Bash 执行 printf "EXPECTED_UI_FAILURE" >&2; exit 7，确认失败后再用 Bash 执行 node -e "console.log(19+23)"。不要省略失败步骤。最后回复“桌面验证完成：42”。')
  await finished(page)
  assert.equal(await page.locator('.message-error').count(), 0)
  assert.match(await page.locator('.assistant-text').last().innerText(), /桌面验证完成[：:]\s*42/)
  const groups = page.locator('[data-tool-group] > [data-slot="trace-collapsible-trigger"]')
  assert.ok(await groups.count() > 0)
  for (const toggle of await groups.all()) {
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'tool groups start closed, including failed calls')
    await toggle.click()
  }
  assert.ok(await page.locator('[data-tool-call]').count() >= 2)
  const failed = page.locator('[data-tool-state="failed"] > [data-slot="trace-collapsible-trigger"]').first()
  assert.equal(await failed.getAttribute('aria-expanded'), 'false', 'failure does not open the command or traceback')
  assert.equal(await page.locator('[data-slot="trace-line"][data-status="running"]').count(), 0)
  const successful = page.locator('[data-tool-state="done"] > [data-slot="trace-collapsible-trigger"]').last()
  await successful.click()
  assert.match(await successful.getAttribute('aria-expanded'), /true/)
  assert.ok(await page.locator('[data-slot="code-block-content"]').filter({ hasText: '42' }).count() > 0)
  await noOverflow(page)
  await page.screenshot({ path: join(output, 'desktop-trace.png'), fullPage: true })
  console.log('PASS: Electron IPC -> SDK Bash -> failure/retry -> Trace output -> final reply')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 850))
  await delay(400)
  await noOverflow(page)
  await page.screenshot({ path: join(output, 'narrow-trace.png'), fullPage: true })
  console.log('PASS: narrow window, expandable output, no horizontal overflow')

  await app.close()
  app = undefined
  page = await launch()
  await page.locator('.assistant-text').filter({ hasText: /桌面验证完成[：:]\s*42/ }).waitFor()
  assert.ok(await page.locator('[data-tool-group]').count() > 0)
  for (const toggle of await page.locator('[data-tool-group] > [data-slot="trace-collapsible-trigger"]').all()) {
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  }
  console.log('PASS: restart restores command history and final answer')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await page.getByRole('gridcell').first().click()
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  const selection = await page.locator('.desktop-assistant-context').innerText()
  const panel = page.locator('.data-workspace-assistant')
  const originalWidth = (await panel.boundingBox()).width
  await page.getByRole('button', { name: '关闭助手', exact: true }).click()
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  assert.equal(await page.locator('.desktop-assistant-context').innerText(), selection)
  assert.ok(Math.abs((await panel.boundingBox()).width - originalWidth) < 3)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 850))
  await page.waitForFunction(() => document.querySelector('.data-workspace-assistant')?.getAttribute('data-overlay') !== null)
  assert.equal(await page.locator('.desktop-assistant-context').innerText(), selection)
  await noOverflow(page)
  await page.getByRole('button', { name: '关闭助手', exact: true }).click()
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  assert.equal(await page.locator('.desktop-assistant-context').innerText(), selection)
  await page.getByRole('button', { name: '关闭助手', exact: true }).click()
  await page.getByRole('button', { name: '诊断对话', exact: true }).click()
  console.log('PASS: data assistant width, narrow overlay and selected range survive close/reopen')

  const started = join(profile, 'workspace', 'outputs', 'ui-started.txt')
  const late = join(profile, 'workspace', 'outputs', 'ui-late.txt')
  await send(page, '只用 Bash 执行下面命令，timeout 设为120000并等待，不要后台运行：node -e "const fs=require(\'fs\');fs.writeFileSync(\'outputs/ui-started.txt\',String(process.pid));setTimeout(()=>fs.writeFileSync(\'outputs/ui-late.txt\',\'unexpected\'),30000)"')
  await waitForFile(started)
  const pid = Number(await readFile(started, 'utf8'))
  await page.getByRole('button', { name: '停止回复', exact: true }).click()
  await finished(page)
  await delay(1000)
  assert.throws(() => process.kill(pid, 0), 'UI cancellation must stop the command child')
  await assert.rejects(access(late))
  assert.equal(await page.locator('[data-slot="trace-line"][data-status="running"]').count(), 0)
  assert.ok(await page.locator('.message-error').count() > 0)
  await page.screenshot({ path: join(output, 'cancelled-trace.png'), fullPage: true })
  console.log('PASS: stop button aborts actual command and settles Trace')

  const closing = join(profile, 'workspace', 'outputs', 'close-started.txt')
  await send(page, '只用 Bash 执行下面命令，timeout设为120000并等待：node -e "const fs=require(\'fs\');fs.writeFileSync(\'outputs/close-started.txt\',String(process.pid));setTimeout(()=>{},30000)"')
  await waitForFile(closing)
  const closePid = Number(await readFile(closing, 'utf8'))
  await app.close()
  app = undefined
  await delay(1000)
  assert.throws(() => process.kill(closePid, 0), 'application shutdown must stop the command child')
  console.log('PASS: application shutdown cleans the SDK command tree')
  assert.deepEqual(errors, [])
  console.log('PASS: no renderer exceptions. Screenshots:', output)
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
