import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
assert.ok(existsSync(join(root, '.gudong-venv/dianzhi-ready.json')), 'Run npm run gudong:setup first')
const profile = await mkdtemp(join(tmpdir(), 'gudong-desktop-'))
const output = join(root, 'output/gudong-desktop')
await mkdir(output, { recursive: true })
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
let app, origin, page
const errors = []
const tabs = [
  ['接待', 'online-im-section'],
  ['订单', 'orders-section'],
  ['商品', 'items-section'],
  ['账号', 'accounts-section'],
]
try {
  app = await _electron.launch({ executablePath: electron, args: [root, '--user-data-dir=' + profile], env, timeout: 40_000 })
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') console.error(message.text().replace(/ticket=[^\s"']+/g, 'ticket=[redacted]')) })
  page.on('requestfailed', request => console.error('Request failed:', new URL(request.url()).pathname, request.failure()?.errorText))
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '闲鱼托管', exact: true }).click()
  const surface = page.getByRole('region', { name: '闲鱼托管', exact: true })
  await surface.getByRole('button', { name: '启动闲鱼服务', exact: true }).click()
  const embedded = page.frameLocator('iframe[title="闲鱼账号、回复与发货工作台"]')
  await embedded.locator('.content-section.active').waitFor({ timeout: 70_000 })
  assert.equal(await embedded.locator('.content-section.active').getAttribute('id'), 'dashboard-section', 'the workbench opens on the overview section')
  assert.equal(await embedded.locator('#sidebar').isVisible(), false, 'embedded mode hides upstream navigation')
  assert.equal(await embedded.locator('[data-menu-id="item-publish"]').isVisible(), false, 'removed sections have no entries')
  assert.equal(await embedded.locator('body').evaluate(() => typeof window.shopDesktop), 'undefined', 'upstream iframe has no desktop bridge')
  await page.screenshot({ path: join(output, 'workspace-1440.png') })
  const status = await page.evaluate(() => window.shopDesktop.xianyuStore.command({ method: 'status' }))
  assert.equal(status.state, 'running'); origin = status.url
  assert.ok(status.dataDirectory.startsWith(profile))

  for (const [label, id] of tabs) {
    await page.getByRole('tab', { name: label, exact: true }).click()
    await embedded.locator(`#${id}.active`).waitFor({ timeout: 20_000 })
    await page.screenshot({ path: join(output, 'tab-' + id.replace('-section', '') + '.png') })
  }

  // 交付 merges delivery rules and card stock behind one tab.
  await page.getByRole('tab', { name: '交付', exact: true }).click()
  await embedded.locator('#auto-delivery-section.active').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '卡券库存', exact: true }).click()
  await embedded.locator('#cards-section.active').waitFor({ timeout: 20_000 })
  await page.screenshot({ path: join(output, 'tab-cards.png') })

  // Removed sections stay unreachable even when upstream asks for them.
  await embedded.locator('body').evaluate(() => window.showSection('about'))
  await page.waitForTimeout(300)
  assert.equal(await embedded.locator('#about-section.active').count(), 0, 'removed sections are blocked')

  await page.setViewportSize({ width: 760, height: 900 })
  assert.equal(await surface.getByRole('button', { name: '停止服务', exact: true }).isVisible(), true)
  assert.equal(await page.getByRole('tab', { name: '接待', exact: true }).isVisible(), true)
  const frameBounds = await surface.locator('iframe').boundingBox()
  assert.ok(frameBounds.width > 300, 'the embedded workbench keeps a usable width')
  await page.screenshot({ path: join(output, 'workspace-760.png') })

  await page.setViewportSize({ width: 1440, height: 960 })
  await surface.getByRole('button', { name: '刷新工作台', exact: true }).click()
  await embedded.locator('.content-section.active').waitFor({ timeout: 15_000 })
  assert.deepEqual(errors, [])
  await surface.getByRole('button', { name: '停止服务', exact: true }).click()
  await surface.getByRole('button', { name: '启动闲鱼服务', exact: true }).waitFor({ timeout: 15_000 })
  assert.equal(await surface.locator('iframe').count(), 0)
  await assert.rejects(fetch(origin + '/health', { signal: AbortSignal.timeout(1000) }))
  await surface.getByRole('button', { name: '启动闲鱼服务', exact: true }).click()
  await embedded.locator('.content-section.active').waitFor({ timeout: 70_000 })
  origin = (await page.evaluate(() => window.shopDesktop.xianyuStore.command({ method: 'status' }))).url
  await app.close(); app = undefined
  await assert.rejects(fetch(origin + '/health', { signal: AbortSignal.timeout(1000) }), 'closing Electron also stops its Python backend')
  console.log(JSON.stringify({ ok: true, profile, screenshots: output, errors }))
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => undefined)
  if (page) console.error('Frame state:', await Promise.all(page.frames().map(async frame => ({ path: new URL(frame.url()).pathname, text: (await frame.locator('body').innerText().catch(() => '')).slice(0, 700) }))))
  const log = await readFile(join(profile, 'gudong-xianyu/service.log'), 'utf8').catch(() => '')
  console.error(log.slice(-3500))
  throw error
} finally {
  await app?.close()
}
