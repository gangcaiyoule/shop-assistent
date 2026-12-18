import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

// Verifies the real Electron wiring: preload bridge, settings entry, settings page and IPC validation.
const root = resolve(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), 'shop-feishu-ui-'))
const profile = join(temporary, 'profile')
const output = join(root, 'output', 'feishu-smoke')
await Promise.all([mkdir(profile, { recursive: true }), mkdir(output, { recursive: true })])
const env = { ...process.env }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[key]
const errors = []
let app
try {
  app = await _electron.launch({
    executablePath: electron,
    args: [root, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'],
    env,
    timeout: 30_000,
  })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => Boolean(window.shopDesktop?.feishu), null, { timeout: 20_000 })
  await page.waitForFunction(async () => (await window.shopDesktop.feishu.status()).state === 'unconfigured', null, { timeout: 10_000 })

  const initial = await page.evaluate(() => window.shopDesktop.feishu.status())
  assert.equal(initial.enabled, false)
  assert.equal(initial.secretSet, false)

  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('heading', { name: '飞书接入', exact: true }).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('#feishu-app-id').isVisible(), true)
  assert.equal(await page.locator('#feishu-app-secret').isVisible(), true)
  await page.screenshot({ path: join(output, 'settings.png') })

  const rejected = await page.evaluate(async () => {
    try {
      await window.shopDesktop.feishu.save({ enabled: true, appId: 'not-an-app-id', secret: 'x' })
      return 'accepted'
    } catch (error) {
      return String(error?.message ?? error)
    }
  })
  assert.match(rejected, /App ID/)

  const saved = await page.evaluate(() => window.shopDesktop.feishu.save({ enabled: false, appId: 'cli_0123456789abcdef' }))
  assert.equal(saved.appId, 'cli_0123456789abcdef')
  assert.equal(saved.enabled, false)

  assert.deepEqual(errors, [])
  console.log('feishu settings smoke ok')
} finally {
  await app?.close().catch(() => undefined)
  await rm(temporary, { recursive: true, force: true })
}
