import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..'), profile = await mkdtemp(join(tmpdir(), '店知 xhs desktop-'))
const output = join(root, 'output/xhs-desktop')
await mkdir(output, { recursive: true })
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app = await _electron.launch({ executablePath: electron, args: [root, '--user-data-dir=' + profile], env, timeout: 30_000 })
  const page = await app.firstWindow()
  await page.waitForFunction(() => window.shopDesktop?.research)
  const initial = await page.evaluate(() => window.shopDesktop.research.status())
  const before = initial.channels.find(c => c.source === 'xiaohongshu')
  assert.equal(before.backend, 'mcp')
  assert.equal(before.profileId, undefined)
  const prepared = await page.evaluate(() => window.shopDesktop.research.prepare('xiaohongshu'))
  const connected = prepared.channels.find(c => c.source === 'xiaohongshu')
  assert.equal(connected.browserConnected, true)
  assert.equal(connected.profileId, 'xiaohongshu-mcp')
  assert.equal(connected.state, 'unknown', 'a running MCP is not proof of account login')
  await page.getByRole('button', { name: '对话工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '调研渠道', exact: true })
  await panel.getByText('小红书 MCP 已连接', { exact: true }).waitFor()
  if (process.argv.includes('--login')) {
    await panel.getByRole('button', { name: '重新获取登录二维码' }).click()
    await panel.getByAltText('使用小红书 App 扫码登录').waitFor({ timeout: 60_000 })
    await page.screenshot({ path: join(output, 'real-login-qr.png') })
    console.log('PASS: actual upstream browser started and real login QR reached the Electron panel')
  }
  await page.screenshot({ path: join(output, 'connected.png') })
  await page.evaluate(() => window.shopDesktop.research.disconnect('xiaohongshu'))
  const disconnected = await page.evaluate(() => window.shopDesktop.research.status())
  assert.equal(disconnected.channels.find(c => c.source === 'xiaohongshu').browserConnected, false)
  // Reconnect once and let the app's shutdown path dispose the owned MCP process.
  await page.evaluate(() => window.shopDesktop.research.prepare('xiaohongshu'))
  console.log('PASS: actual Electron IPC → worker → real MCP startup, channel state, disconnect and shutdown')
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}
