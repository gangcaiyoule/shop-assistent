import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), '店知 features-'))
const profile = join(temporary, '应用数据')
const output = join(root, 'output', 'features-smoke')
await Promise.all([mkdir(profile), mkdir(output, { recursive: true })])
const offlineEntry = join(temporary, 'offline-main.mjs')
await writeFile(offlineEntry, `process.loadEnvFile = () => {};\ndelete process.env.ANTHROPIC_API_KEY;\ndelete process.env.ANTHROPIC_AUTH_TOKEN;\nawait import(${JSON.stringify(pathToFileURL(join(root, 'desktop-dist', 'main.mjs')).href)});\n`)
const env = { ...process.env }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[key]
const errors = []
let app
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [offlineEntry, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'], env, timeout: 30_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => window.shopDesktop?.attachments && window.shopDesktop?.tasks)
  return page
}
async function waitForRun(page, id) {
  const end = Date.now() + 30_000
  while (Date.now() < end) {
    const run = await page.evaluate(async (id) => (await window.shopDesktop.tasks.runs()).find((run) => run.id === id), id)
    if (run && !['queued', 'running'].includes(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('Task did not settle within 30 seconds')
}

try {
  let page = await launch()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4aMAAAAASUVORK5CYII='
  const image = await page.evaluate((data) => window.shopDesktop.attachments.add({ name: '参考图.png', mimeType: 'image/png', data }), png)
  assert.equal(image.kind, 'image')
  assert.equal(image.status, 'ready')
  assert.match(await page.evaluate((id) => window.shopDesktop.attachments.preview(id), image.id), /^data:image\/png;base64,/)
  const bytes = await readFile(join(root, 'docs', 'fixtures', 'shop-sales-test.xlsx'))
  const workbook = await page.evaluate((data) => window.shopDesktop.attachments.add({ name: '经营数据.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data }), bytes.toString('base64'))
  assert.equal(workbook.status, 'needs_confirmation')
  const confirmed = await page.evaluate(({ id, sheets }) => window.shopDesktop.attachments.confirmWorkbook(id, sheets), {
    id: workbook.id, sheets: workbook.preview.sheets.map((sheet) => ({ sheetId: sheet.sheetId, headerRow: sheet.headerRow })),
  })
  assert.equal(confirmed.status, 'ready')
  assert.equal(confirmed.workbook.sheets[0].headerRow, 3)
  const library = await page.evaluate(() => window.shopDesktop.data.listWorkbooks())
  assert.equal(library.ok, true)
  assert.equal(library.data[0].fileId, confirmed.workbook.fileId)
  console.log('PASS: native attachment IPC stores pixels, confirms the third header row, and shares the workbook library')

  const rejected = await page.evaluate(async () => {
    try { await window.shopDesktop.attachments.add({ name: 'bad.png', mimeType: 'image/png', data: btoa('not a real image') }); return false }
    catch { return true }
  })
  assert.equal(rejected, true)
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
  assert.deepEqual(await page.evaluate(() => window.shopDesktop.attachments.pick()), [])
  console.log('PASS: malformed image data is rejected and cancelling the native picker is harmless')

  const beforeTask = await page.evaluate(() => window.shopDesktop.history())
  const task = await page.evaluate(() => window.shopDesktop.tasks.save({
    title: '无凭证执行验证', prompt: '读取今日关心的经营信息，并说明来源。', workspaceId: 'default',
    schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: false, notifyOnFinish: false, webEnabled: true,
  }))
  const queued = await page.evaluate((id) => window.shopDesktop.tasks.runNow(id), task.id)
  assert.equal(queued.status, 'queued')
  const run = await waitForRun(page, queued.id)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /模型凭据/)
  assert.equal((await page.evaluate(() => window.shopDesktop.history())).current?.id, beforeTask.current?.id)
  assert.deepEqual(await page.evaluate(() => window.shopDesktop.history()), beforeTask)
  const invalidTask = await page.evaluate(async () => {
    try { await window.shopDesktop.tasks.save({ title: '错误', prompt: 'test', workspaceId: 'missing', schedule: { kind: 'interval', minutes: 0 }, timezone: 'No/SuchZone', enabled: true, notifyOnFinish: false }); return false }
    catch { return true }
  })
  assert.equal(invalidTask, true)
  assert.equal((await page.evaluate(() => window.shopDesktop.tasks.list())).length, 1)
  console.log('PASS: task IPC persists failure records, validates plans, and leaves chat state untouched')

  const failure = await page.evaluate(async ({ imageId, workbookId }) => {
    try { await window.shopDesktop.send(crypto.randomUUID(), '', undefined, { attachmentIds: [imageId, workbookId], references: [], webEnabled: false }); return '' }
    catch (error) { return error.message }
  }, { imageId: image.id, workbookId: confirmed.id })
  assert.match(failure, /模型凭据/)
  const chat = await page.evaluate(() => window.shopDesktop.history())
  assert.equal(chat.current.turns.length, 1)
  assert.equal(chat.current.turns[0].attachments.length, 2)
  assert.equal(chat.current.turns[0].options.webEnabled, false)
  assert.match(chat.current.turns[0].question, /请分析/)
  await app.close(); app = undefined
  page = await launch()
  const restored = await page.evaluate(() => window.shopDesktop.history())
  assert.equal(restored.current.id, chat.current.id)
  assert.equal(restored.current.turns[0].attachments[0].id, image.id)
  assert.match(await page.evaluate((id) => window.shopDesktop.attachments.preview(id), image.id), /^data:image\/png/)
  assert.equal((await page.evaluate(() => window.shopDesktop.tasks.runs()))[0].status, 'failed')
  assert.equal((await page.evaluate(() => window.shopDesktop.tasks.list()))[0].id, task.id)
  console.log('PASS: attachment-only chat, metadata, independent task records, and previews survive an application restart')

  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByText('无凭证执行验证', { exact: true }).first().waitFor()
  await page.screenshot({ path: join(output, 'tasks.png'), fullPage: true })
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  await page.getByRole('textbox', { name: '经营问题', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'data-and-assistant.png'), fullPage: true })
  await page.getByRole('button', { name: '关闭助手', exact: true }).first().click()
  await page.getByRole('button', { name: '分析图表', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  await page.getByRole('textbox', { name: '经营问题', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'charts-and-assistant.png'), fullPage: true })
  assert.deepEqual(errors, [])
  console.log('PASS: task, data and chart pages share the persistent assistant without renderer errors. Screenshots:', output)
} finally {
  await app?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')))
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
