import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createXhsRuntime, XHS_AGENT_TOOLS, XHS_VERSION } from '../desktop-dist/xiaohongshu-runtime.mjs'
const runtime = createXhsRuntime(resolve('output/xhs-live/profile'))
try {
  await runtime.connect()
  const result = await runtime.rpc('tools/list', {})
  const names = result.tools.map(tool => tool.name)
  assert.deepEqual(XHS_AGENT_TOOLS.filter(name => !names.includes(name)), [])
  const config = await runtime.agentConfig()
  const response = await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'dianzhi-smoke', version: '1' } } }) })
  assert.ok((await response.json()).result.serverInfo)
  let browser
  if (process.argv.includes('--browser')) {
    const loginState = await runtime.check()
    assert.notEqual(loginState, 'unknown')
    await runtime.login()
    const state = await runtime.status()
    assert.ok(loginState === 'ready' || state.loginQrCode, 'Browser must return a login QR code when logged out')
    browser = { loginState, qrcode: !!state.loginQrCode }
  }
  console.log(JSON.stringify({ version: XHS_VERSION, connected: true, toolCount: names.length, initialize: true, browser, platformActions: 0 }))
} finally { await runtime.disconnect(); await runtime.dispose() }
