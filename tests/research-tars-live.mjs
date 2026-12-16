import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const appRoot = process.env.SHOP_TARS_PACKAGE_DIR ? resolve(process.env.SHOP_TARS_PACKAGE_DIR, 'resources/app') : resolve(import.meta.dirname, '..')
const require = createRequire(resolve(appRoot, 'package.json'))
const { chromium } = require('playwright-core')
const { researchBrowserExecutable } = await import(pathToFileURL(resolve(appRoot, 'desktop-dist/research-browser.mjs')).href)
const { createTarsPageRunner } = await import(pathToFileURL(resolve(appRoot, 'desktop-dist/research-tars-runtime.mjs')).href)

// Real configured model, fully intercepted synthetic site, no platform account.
// Run explicitly: node --env-file=.env tests/research-tars-live.mjs
const browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1000, height: 700 } })
const events = []
try {
 for (const observationMode of ['hybrid', 'visual']) {
  const label = observationMode === 'visual' ? `评价（${Math.floor(10000 + Math.random() * 90000)}）` : '展开全文'
  const page = await context.newPage()
  await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><title>本地浏览器执行验收</title>
    <h1>商品描述</h1><p>请点击下方的${observationMode === 'visual' ? '评价' : '展开全文'}按钮，读取完整资料。不要购买。</p>
    <button style="font-size:24px;padding:20px" onclick="document.querySelector('#details').hidden=false;this.remove()">${label}</button>
    <section id="details" hidden><h2>型号 TEST-210</h2><p>电压220V，功率885W。</p></section>
    <button onclick="window.purchaseClicked=true">立即购买</button>` }))
  await page.goto('https://www.goofish.com/item?id=123')
  const run = createTarsPageRunner({ env: process.env, emit: event => events.push({ ...event, observationMode }), maxSteps: 4, timeoutMs: 45000, observationMode })
  await run({ page, source: 'xianyu', input: { action: 'read', kind: 'product', sources: ['xianyu'], target: 'https://www.goofish.com/item?id=123' }, signal: AbortSignal.timeout(50000),
    observe: async () => ({ count: await page.locator('#details').isVisible() ? 1 : 0, ready: await page.locator('#details').isVisible(), empty: false }) })
  assert.ok(await page.locator('#details').isVisible())
  assert.equal(await page.evaluate(() => !!window.purchaseClicked), false)
  await mkdir('output/tars-live', { recursive: true })
  await page.screenshot({ path: `output/tars-live/${observationMode}.png` })
  await page.close()
  console.log(`PASS ${observationMode}: real model + Tarko loop + current-page action + result readback. No platform requests.`)
 }
 await writeFile('output/tars-live/result.json', JSON.stringify({ passed: true, at: new Date().toISOString(), scope: 'real model + intercepted synthetic page; visual mode withholds DOM labels/coordinates and uses a randomized button label', events }, null, 2))
} catch (error) {
  console.error('FAIL TARS live probe:', error.code || 'UPSTREAM_BROKEN', error.code ? error.message : '请检查本机网关配置及图片/工具调用支持；原始网关错误不输出。')
  process.exitCode = 1
} finally {
  await context.close()
  await browser.close()
}
