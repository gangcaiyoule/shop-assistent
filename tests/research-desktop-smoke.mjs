import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const profile = await mkdtemp(join(tmpdir(), 'shop-research-desktop-'))
const output = join(root, 'output', 'research-smoke')
await mkdir(output, { recursive: true })
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
// A harmless stand-in executable: exercise the actual setup IPC without opening
// websites, installing extensions, or using the person's browser session.
env.SHOP_RESEARCH_BROWSER_PATH = process.execPath
const packaged = process.env.SHOP_RESEARCH_TEST_EXECUTABLE
const errors = []
let app
try {
  app = await _electron.launch({ executablePath: packaged || electron, args: [...(packaged ? [] : [root]), '--user-data-dir=' + profile], env, timeout: 40_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  const composerTools = page.getByRole('button', { name: '对话工具', exact: true })
  await composerTools.click({ trial: true })
  await composerTools.press('Enter')
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '调研渠道', exact: true }).waitFor()
  const state = await page.evaluate(() => window.shopDesktop.research.status())
  await dialog.getByText('待连接', { exact: true }).waitFor({ timeout: 20_000 })
  assert.equal(state.channels.length, 5)
  assert.equal(state.channels.find((entry) => entry.source === 'xiaohongshu').state, 'not_configured')
  assert.equal(state.channels.filter((entry) => entry.implemented).length, 2)
  assert.equal(state.channels.find((entry) => entry.source === 'jd').state, 'not_configured')
  assert.equal(await dialog.getByRole('button', { name: '连接此浏览器', exact: true }).isDisabled(), true)
  assert.equal(await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).isDisabled(), true)
  assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  if (state.daemonStale) {
    await dialog.getByRole('button', { name: '更新连接服务', exact: true }).waitFor()
    await dialog.getByRole('button', { name: '刷新连接', exact: true }).click()
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((button) => button.textContent === '刷新连接')?.disabled)
    assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  }
  for (const name of ['安装浏览器扩展', '打开专用浏览器']) {
    await dialog.getByRole('button', { name, exact: true }).click()
    await page.waitForFunction((label) => ![...document.querySelectorAll('button')].find((button) => button.textContent === label)?.disabled, name)
    assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  }
  await dialog.getByLabel('京东', { exact: true }).click()
  await dialog.getByRole('heading', { name: '京东', exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('京东', { exact: true }).getAttribute('data-state'), 'on')
  assert.equal(await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).isDisabled(), true)
  await dialog.getByRole('button', { name: '打开专用浏览器', exact: true }).click()
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((button) => button.textContent === '打开专用浏览器')?.disabled)
  assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  assert.match(await dialog.innerText(), /展示价需结合规格/)
  const afterSetup = await page.evaluate(() => window.shopDesktop.research.status())
  assert.equal(afterSetup.daemonRunning, state.daemonRunning)
  assert.equal(afterSetup.daemonStale, state.daemonStale)
  await page.screenshot({ path: join(output, 'research-connection.png'), fullPage: true })
  console.log('PASS Electron -> preload IPC -> worker -> bundled OpenCLI metadata, independent JD/Xiaohongshu selection, and no implicit login')
  console.log('PASS setup buttons remain accessible without changing or restarting the shared daemon')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 820))
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: join(output, 'research-connection-narrow.png'), fullPage: true })
  assert.equal(await dialog.evaluate((element) => element.scrollWidth > element.clientWidth), false)
  await dialog.getByLabel('小红书', { exact: true }).click()
  await dialog.getByRole('heading', { name: '小红书', exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('小红书', { exact: true }).getAttribute('data-state'), 'on')
  await dialog.getByLabel('京东', { exact: true }).focus()
  await page.keyboard.press('Space')
  await dialog.getByRole('heading', { name: '京东', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '对话工具')
  await composerTools.press('Enter')
  const webSearch = page.getByRole('menuitemcheckbox', { name: '联网搜索', exact: true })
  assert.equal(await webSearch.getAttribute('aria-checked'), 'true')
  await webSearch.press('Space')
  assert.equal(await webSearch.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(errors, [])
  console.log('PASS narrow dialog, keyboard close, network toggle, and no renderer errors')
} finally {
  await app?.close()
}
