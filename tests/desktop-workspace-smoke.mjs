import assert from 'node:assert/strict'
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

assert.ok(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN, 'Configure model credentials for the live workspace test.')
const root = resolve(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), '店知 workspaces-'))
const profile = join(temporary, '应用数据')
const cafe = join(temporary, '梧桐咖啡')
const branch = join(temporary, '湖滨分店')
const movedCafe = join(temporary, '梧桐咖啡 moved')
await Promise.all([profile, cafe, branch].map((path) => mkdir(path)))
await copyFile(join(root, 'docs', 'fixtures', 'shop-sales-test.xlsx'), join(cafe, '11月销售明细.xlsx'))
const output = join(root, 'output', 'workspace-smoke')
await mkdir(output, { recursive: true })
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app
const errors = []

async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'], env, timeout: 30_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="经营问题"]') && !document.querySelector('textarea[aria-label="经营问题"]').disabled)
  return page
}
async function stubPicker(path) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] }
  }, path)
}
async function browse(page, path) {
  await stubPicker(path)
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).click()
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="经营问题"]').disabled)
}
async function send(page, text) {
  await page.getByRole('textbox', { name: '经营问题' }).fill(text)
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  assert.equal(await page.locator('.workspace-context').count(), 0)
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 180_000 })
  assert.equal(await page.locator('.message-error').count(), 0, await page.locator('.message-error').allTextContents())
}
async function snapshot(page) { return page.evaluate(() => window.shopDesktop.history()) }
async function cleanComposer(page) {
  assert.equal(await page.locator('.workspace-context, .composer-caption, .directory-readonly').count(), 0)
  assert.equal(await page.getByRole('button', { name: '选择工作文件夹', exact: true }).count(), 0)
}
async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
}

try {
  let page = await launch()
  await browse(page, null)
  assert.equal((await snapshot(page)).workspaces.length, 1)
  assert.equal((await snapshot(page)).draftWorkspaceId, 'default')
  console.log('PASS: cancelling the native directory dialog preserves the draft')

  await browse(page, cafe)
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).filter({ hasText: '梧桐咖啡' }).waitFor()
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).click()
  await page.screenshot({ path: join(output, 'new-conversation.png'), fullPage: true })
  await page.keyboard.press('Escape')
  const selected = await snapshot(page)
  const workspaceA = selected.draftWorkspaceId

  await send(page, '核对梧桐咖啡的文件执行环境。请用 Bash 执行 pwd，再使用 Node 将 19+23 的结果写入 outputs/门店验证.txt，读回确认。最后简洁回复验证结果和文件名。')
  const cafeResult = (await readFile(join(cafe, 'outputs', '门店验证.txt'), 'utf8')).trim()
  assert.match(cafeResult, /^(?:19\s*\+\s*23\s*=\s*)?42$/)
  await assert.rejects(access(join(profile, 'workspace', 'outputs', '门店验证.txt')))
  await cleanComposer(page)
  const a = (await snapshot(page)).current
  assert.equal(a.workspaceId, workspaceA)
  const illegal = await page.evaluate(async () => {
    const failures = []
    for (const operation of [() => window.shopDesktop.selectWorkspace('default'), () => window.shopDesktop.pickWorkspace()]) {
      try { await operation(); failures.push('unexpected success') } catch (error) { failures.push(error.message) }
    }
    return failures
  })
  assert.ok(illegal.every((error) => error.includes('不能更改')))
  await noOverflow(page)
  await page.screenshot({ path: join(output, 'conversation.png'), fullPage: true })
  console.log('PASS: actual Bash cwd and generated file use the selected folder; IPC rejects rebinding')

  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.getByRole('button', { name: '选择工作文件夹', exact: true }).waitFor()
  assert.equal(await page.locator('.workspace-picker-popover').count(), 0)
  assert.equal((await snapshot(page)).draftWorkspaceId, workspaceA)
  await browse(page, branch)
  await send(page, '核对湖滨分店的执行环境。用 Bash 调用 Node 将 84 写入 outputs/分店验证.txt，文件内容必须只有数字 84，再读回。只回复结果。')
  assert.equal((await readFile(join(branch, 'outputs', '分店验证.txt'), 'utf8')).trim(), '84')
  assert.equal((await readFile(join(cafe, 'outputs', '门店验证.txt'), 'utf8')).trim(), cafeResult)
  const b = (await snapshot(page)).current
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.sessionId, b.sessionId)
  assert.ok(b.turns.every((turn) => !turn.question.includes('梧桐咖啡')))
  const folderA = page.locator('.conversation-folder').filter({ hasText: '梧桐咖啡' })
  if (await folderA.getAttribute('aria-expanded') !== 'true') await folderA.click()
  await page.getByRole('button', { name: a.title, exact: true }).click()
  await page.locator('.assistant-text').filter({ hasText: '42' }).waitFor()
  assert.equal((await snapshot(page)).current.id, a.id)
  await cleanComposer(page)
  console.log('PASS: independent folder histories and SDK sessions; old conversation restores original binding')

  await app.close(); app = undefined
  page = await launch()
  assert.equal((await snapshot(page)).current.id, a.id)
  await cleanComposer(page)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 850))
  await noOverflow(page)
  await page.screenshot({ path: join(output, 'narrow-conversation.png'), fullPage: true })
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  assert.equal((await snapshot(page)).current.id, a.id)
  console.log('PASS: restart, narrow window, and sidebar collapse preserve the bound conversation')

  await app.close(); app = undefined
  assert.ok(resolve(cafe).startsWith(resolve(temporary) + '\\'))
  assert.ok(resolve(movedCafe).startsWith(resolve(temporary) + '\\'))
  await rename(cafe, movedCafe)
  app = await _electron.launch({ executablePath: electron, args: [root, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'], env })
  page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByText('工作文件夹不可用', { exact: true }).waitFor()
  assert.ok(await page.getByRole('textbox', { name: '经营问题' }).isDisabled())
  await cleanComposer(page)
  await page.screenshot({ path: join(output, 'missing-directory.png'), fullPage: true })
  await assert.rejects(access(cafe))
  await rename(movedCafe, cafe)
  await page.getByRole('button', { name: '重新检查', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="经营问题"]').disabled)
  assert.equal((await snapshot(page)).current.workspaceId, a.workspaceId)
  await cleanComposer(page)
  console.log('PASS: unavailable directory blocks execution; restoring the original path keeps the binding')
  assert.deepEqual(errors, [])
  console.log('PASS: no renderer exceptions. Screenshots:', output)
} finally {
  await app?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + '\\'))
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
