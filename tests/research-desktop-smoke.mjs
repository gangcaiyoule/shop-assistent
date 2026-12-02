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
  async function openFromMenu() {
    await composerTools.click({ trial: true })
    await composerTools.press('Enter')
    await page.getByRole('menuitem', { name: '调研渠道', exact: true }).press('Enter')
  }
  await openFromMenu()
  const dialog = page.getByRole('dialog', { name: '调研渠道', exact: true })
  const sourcePicker = dialog.getByRole('combobox', { name: '选择调研渠道' })
  async function chooseSource(name, keyboard = false) {
    if (keyboard) await sourcePicker.press('Space')
    else await sourcePicker.click()
    const option = page.getByRole('option', { name, exact: true })
    if (keyboard) await option.press('Enter')
    else await option.click()
    assert.equal((await sourcePicker.innerText()).trim(), name)
  }
  await page.waitForFunction(() => document.querySelector('button[aria-label="重新检测"]:enabled'))
  const state = await page.evaluate(() => window.shopDesktop.research.status())
  await dialog.getByText(state.daemonStale ? '连接服务待更新' : '待连接', { exact: true }).waitFor({ timeout: 20_000 })
  assert.equal(state.channels.length, 7)
  assert.equal(state.channels.find((entry) => entry.source === 'xiaohongshu').state, 'not_configured')
  assert.equal(state.channels.filter((entry) => entry.implemented).length, 5)
  assert.equal(state.channels.find((entry) => entry.source === 'jd').state, 'not_configured')
  if (!state.profiles.some((profile) => profile.connected)) assert.equal(await dialog.getByRole('button', { name: '连接此浏览器', exact: true }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).count(), 0)
  assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  if (state.daemonStale) {
    await dialog.getByRole('button', { name: '更新连接服务', exact: true }).waitFor()
    await dialog.getByRole('button', { name: '重新检测' }).click()
    await page.waitForFunction(() => document.querySelector('button[aria-label="重新检测"]:enabled'))
    await dialog.getByText('连接服务待更新', { exact: true }).waitFor()
  }
  if (!await dialog.getByRole('button', { name: '安装浏览器扩展' }).isVisible()) await dialog.getByRole('button', { name: '首次连接指南' }).click()
  for (const name of ['安装浏览器扩展', '打开专用浏览器']) {
    await dialog.getByRole('button', { name, exact: true }).click()
    await page.waitForFunction((label) => [...document.querySelectorAll('button:enabled')].some((button) => button.getAttribute('aria-label') === label), name)
    assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  }
  await chooseSource('京东')
  if (!await dialog.getByRole('button', { name: '安装浏览器扩展' }).isVisible()) await dialog.getByRole('button', { name: '首次连接指南' }).click()
  assert.match(await dialog.innerText(), /展示价需结合规格/)
  await dialog.getByRole('button', { name: '打开专用浏览器', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('button[aria-label="打开专用浏览器"]:enabled'))
  assert.equal(await dialog.getByText('操作未完成', { exact: true }).count(), 0)
  const afterSetup = await page.evaluate(() => window.shopDesktop.research.status())
  assert.equal(afterSetup.daemonRunning, state.daemonRunning)
  assert.equal(afterSetup.daemonStale, state.daemonStale)
  await page.screenshot({ path: join(output, 'research-connection.png'), fullPage: true })
  console.log('PASS Electron -> preload IPC -> worker -> bundled OpenCLI metadata, with explicit profile selection and no implicit login')
  console.log('PASS setup buttons remain accessible without changing or restarting the shared daemon')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '对话工具')
  // Make the timeout and recovery reproducible while exercising the built renderer and preload.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('research:request')
    const bindings = {}
    ipcMain.handle('research:request', (_event, command) => {
      if (command.method === 'status') throw new Error('浏览器查询超时，已停止等待。')
      if (command.method === 'bind') bindings[command.source] = command.profileId
      if (command.method === 'login' && ['suning', 'xianyu'].includes(command.source)) bindings[command.source] = 'playwright-' + command.source
      if (command.method === 'disconnect') delete bindings[command.source]
      return {
        daemonRunning: true, daemonStale: command.source === 'suning',
        profiles: [
          { id: 'demo-browser', label: '门店浏览器', connected: true },
          { id: 'other-browser', label: '备用浏览器', connected: true },
        ],
        channels: ['xiaohongshu', 'jd', 'suning', 'xianyu'].map(source => ({ source, backend: ['suning', 'xianyu'].includes(source) ? 'playwright' : 'opencli', state: bindings[source] ? 'unknown' : 'not_configured', profileId: bindings[source], message: '登录状态将在首次查询时确认。' })),
      }
    })
  })
  // Reload to exercise first detection failing before any channel status has been read.
  await page.reload()
  await openFromMenu()
  await dialog.getByText('浏览器检测超时', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('正在检测', { exact: true }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '首次连接指南' }).getAttribute('aria-expanded'), 'false')
  const retry = dialog.getByRole('button', { name: '重新检测' })
  await retry.hover()
  const panel = await dialog.boundingBox()
  const composerTop = await composerTools.evaluate(button => button.closest('[data-slot="input-group"]').getBoundingClientRect().top)
  assert.ok(panel.y + panel.height <= composerTop + 1, 'the research panel must clear the whole composer')
  await page.screenshot({ path: join(output, 'research-timeout.png') })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 820))
  await page.waitForFunction(() => innerWidth <= 640)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.equal(await dialog.evaluate(element => element.scrollWidth > element.clientWidth), false)
  await page.screenshot({ path: join(output, 'research-connection-narrow.png'), fullPage: true })
  await retry.click()
  await chooseSource('京东', true)
  const chooseBrowser = dialog.getByRole('combobox', { name: '选择浏览器' })
  await chooseBrowser.waitFor()
  assert.equal(await dialog.getByRole('button', { name: '连接此浏览器' }).isDisabled(), true)
  await chooseBrowser.click()
  await page.getByRole('option', { name: /门店浏览器/ }).click()
  await dialog.getByRole('button', { name: '连接此浏览器' }).click()
  await dialog.getByText('浏览器已连接，登录待确认', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).waitFor()
  await chooseSource('小红书')
  await dialog.getByText('待连接', { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '连接此浏览器' }).isDisabled(), true)
  await chooseSource('京东')
  await dialog.getByText('浏览器已连接，登录待确认', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '管理连接' }).click()
  await dialog.getByRole('button', { name: '打开专用浏览器', exact: true }).waitFor()
  await dialog.getByRole('button', { name: '断开渠道' }).click()
  await dialog.getByText('待连接', { exact: true }).waitFor()
  await chooseSource('苏宁易购', true)
  if (!await dialog.getByText(/打开苏宁易购专用 Chrome/).isVisible()) await dialog.getByRole('button', { name: '首次连接指南' }).click()
  await dialog.getByText(/打开苏宁易购专用 Chrome/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '安装浏览器扩展' }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '连接此浏览器' }).count(), 0)
  await dialog.getByRole('button', { name: '重新检测' }).click()
  await dialog.getByText('待连接', { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '更新连接服务' }).count(), 0, 'OpenCLI staleness must not affect Suning')
  await dialog.getByRole('button', { name: '打开专用浏览器', exact: true }).click()
  await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'research-suning-narrow.png'), fullPage: true })
  await chooseSource('闲鱼', true)
  if (!await dialog.getByText(/打开闲鱼专用 Chrome/).isVisible()) await dialog.getByRole('button', { name: '首次连接指南' }).click()
  await dialog.getByText(/打开闲鱼专用 Chrome/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '安装浏览器扩展' }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '连接此浏览器' }).count(), 0)
  await dialog.getByRole('button', { name: '打开专用浏览器', exact: true }).click()
  await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).waitFor()
  if (!await dialog.getByText(/暂不支持评价或留言/).isVisible()) await dialog.getByRole('button', { name: '首次连接指南' }).click()
  await dialog.getByText(/暂不支持评价或留言/).waitFor()
  await page.screenshot({ path: join(output, 'research-xianyu-narrow.png'), fullPage: true })
  assert.equal(await dialog.evaluate(element => element.scrollWidth > element.clientWidth), false)
  await dialog.getByRole('button', { name: '管理连接' }).click()
  await dialog.getByRole('button', { name: '断开渠道' }).click()
  await dialog.getByText('待连接', { exact: true }).waitFor()
  await chooseSource('苏宁易购', true)
  await dialog.getByRole('button', { name: '登录或处理验证', exact: true }).waitFor()

  assert.equal(await dialog.evaluate(element => element.scrollWidth > element.clientWidth), false)
  await dialog.getByRole('button', { name: '管理连接' }).click()
  await dialog.getByRole('button', { name: '断开渠道' }).click()
  await dialog.getByText('待连接', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '对话工具')
  await composerTools.press('Enter')
  const webSearch = page.getByRole('menuitemcheckbox', { name: '联网搜索', exact: true })
  assert.equal(await webSearch.getAttribute('aria-checked'), 'true')
  await webSearch.press('Space')
  assert.equal(await webSearch.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '经营数据', exact: true }).click()
  await page.getByRole('button', { name: '打开助手', exact: true }).click()
  const directTrigger = page.getByRole('button', { name: '调研渠道', exact: true })
  await directTrigger.click()
  await dialog.getByText('浏览器检测超时', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '调研渠道')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(errors, [])
  console.log('PASS first-check timeout, retry, independent JD/Xiaohongshu binding, Suning login without extension or stale-daemon dependency, disconnect, narrow popover and keyboard close')
} finally {
  await app?.close()
}
