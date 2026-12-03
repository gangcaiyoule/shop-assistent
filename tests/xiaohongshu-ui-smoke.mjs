import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'frontend/dist'), output = join(root, 'output/xhs-ui')
await mkdir(output, { recursive: true })
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, '.' + new URL(req.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(target)] ?? 'application/octet-stream')
    res.end(await readFile(target))
  } catch { res.writeHead(404).end() }
})
let browser
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    let connected = false, ready = false, connectionPhase = 'idle', cancelLogin
    window.xhsFixture = { hangLogin: false }
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const channel = () => ({ source: 'xiaohongshu', label: '小红书', implemented: true, backend: 'mcp', actions: ['search', 'read', 'comments'], connectionPhase, state: ready ? 'ready' : connected ? 'unknown' : 'not_configured', profileId: connected ? 'xiaohongshu-mcp' : undefined, browserConnected: connected, message: connectionPhase === 'starting_browser' ? '正在启动小红书专用浏览器…' : ready ? '已确认小红书登录。' : '请使用小红书 App 扫码，再检查登录状态。',
      loginQrCode: connected && !ready ? 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"><rect width="192" height="192" fill="white"/><path d="M16 16h48v48H16zM128 16h48v48h-48zM16 128h48v48H16zM80 80h32v32H80zM128 128h48v48h-48z" fill="black"/></svg>') : undefined })
    const status = () => ({ daemonRunning: false, daemonStale: true, profiles: [], channels: [channel()] })
    window.shopDesktop = {
      async history() { return { workspaces: [workspace], conversations: [], draftWorkspaceId: 'default' } },
      onEvent() { return () => {} }, data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: {
        async status() { return status() },
        async login() {
          if (window.xhsFixture.hangLogin) { connectionPhase = 'starting_browser'; await new Promise((resolve, reject) => { cancelLogin = reject }) }
          connected = true; return status()
        },
        async cancelConnection() { connectionPhase = 'cancelled'; cancelLogin?.(new Error('已取消小红书连接')); return status() },
        async check() { ready = true; return status() },
        async disconnect() { connected = ready = false; return status() },
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: '对话工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '调研渠道', exact: true })
  await panel.getByRole('button', { name: '连接并扫码登录' }).waitFor()
  assert.equal(await panel.getByRole('button', { name: '安装浏览器扩展' }).count(), 0)
  assert.equal(await panel.getByRole('button', { name: '更新连接服务' }).count(), 0, 'stale OpenCLI cannot block MCP')
  await panel.getByRole('button', { name: '连接并扫码登录' }).click()
  await panel.getByAltText('使用小红书 App 扫码登录').waitFor()
  await page.screenshot({ path: join(output, 'qr-wide.png') })
  await page.setViewportSize({ width: 680, height: 760 })
  await page.screenshot({ path: join(output, 'qr-narrow.png') })
  const bounds = await panel.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 680)
  await panel.getByRole('button', { name: '检查登录状态' }).click()
  assert.equal(await panel.getByAltText('使用小红书 App 扫码登录').count(), 0)
  await page.screenshot({ path: join(output, 'ready.png') })
  await panel.getByRole('button', { name: '管理连接' }).click()
  await panel.getByRole('button', { name: '断开渠道' }).click()
  await panel.getByRole('button', { name: '连接并扫码登录' }).waitFor()
  await page.evaluate(() => { window.xhsFixture.hangLogin = true })
  await panel.getByRole('button', { name: '连接并扫码登录' }).click()
  await panel.getByText('正在启动小红书专用浏览器…', { exact: true }).first().waitFor()
  await page.screenshot({ path: join(output, 'connection-progress.png') })
  await panel.getByRole('button', { name: '取消连接', exact: true }).click()
  await panel.getByRole('button', { name: '连接并扫码登录' }).waitFor({ state: 'visible' })
  assert.equal(await panel.getByRole('button', { name: '连接并扫码登录' }).isEnabled(), true)
  assert.deepEqual(errors, [])
  console.log('PASS: XHS MCP connection, QR display, login check, disconnect, progress polling, cancellation, no OpenCLI dependency, narrow layout')
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
