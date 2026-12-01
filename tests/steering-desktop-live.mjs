import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const profile = await mkdtemp(join(tmpdir(), 'shop-steering-desktop-'))
const output = join(root, 'output/steering')
await mkdir(output, { recursive: true })
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app = await _electron.launch({ executablePath: electron, args: [root, '--user-data-dir=' + profile], env, timeout: 40_000 })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate(() => {
    window.liveSteeringTools = 0
    window.shopDesktop.onEvent((_id, event) => { if (event.type === 'tool_start' && event.tool === 'Bash') window.liveSteeringTools++ })
  })
  const input = page.getByRole('textbox', { name: '经营问题' })
  await input.fill('先调用一次 Bash 执行 sleep 6，等待完成，再回复 ORIGINAL_TARGET。不要省略工具。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.waitForFunction(() => window.liveSteeringTools > 0, { timeout: 90_000 })
  await input.fill('修改最终要求：不要回复原来的标记，最终只回复 DESKTOP_STEERING_5824。')
  await input.press('Enter')
  const staged = page.getByLabel('待发送的引导消息')
  await staged.waitFor()
  await staged.getByRole('button', { name: '引导', exact: true }).click()
  await page.getByLabel('已接入的引导消息').waitFor({ timeout: 90_000 })
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 90_000 })
  const snapshot = await page.evaluate(() => window.shopDesktop.history())
  const turn = snapshot.current.turns.at(-1)
  assert.equal(turn.finished, true)
  assert.equal(turn.steering.length, 1)
  assert.equal(turn.steering[0].status, 'received')
  assert.match(turn.answer, /DESKTOP_STEERING_5824/)
  assert.ok(turn.parts.some((part) => part.type === 'steering'))
  await page.screenshot({ path: join(output, 'desktop-live.png') })
  // A stale sender must not accidentally steer a different task.
  const stale = await page.evaluate(async () => {
    try { await window.shopDesktop.steer(crypto.randomUUID(), crypto.randomUUID(), '过期引导'); return false }
    catch { return true }
  })
  assert.equal(stale, true)
  await app.close()
  app = await _electron.launch({ executablePath: electron, args: [root, '--user-data-dir=' + profile], env, timeout: 40_000 })
  const restored = await app.firstWindow()
  await restored.getByLabel('已接入的引导消息').waitFor()
  const reloaded = await restored.evaluate(() => window.shopDesktop.history())
  assert.deepEqual(reloaded.current.turns.at(-1).steering, turn.steering)
  assert.deepEqual(errors, [])
  console.log('PASS: real desktop UI → IPC → worker → SDK steering, final response, persisted history and stale-run rejection')
} finally { await app?.close() }
