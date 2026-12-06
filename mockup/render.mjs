import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const here = import.meta.dirname
const out = join(here, 'shots')
await mkdir(out, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const app = await _electron.launch({
  executablePath: electron,
  args: [join(here, 'electron-main.cjs')],
  env,
  timeout: 30_000,
})

const page = await app.firstWindow()
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
await page.waitForSelector('.composer')
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(400)

const shot = (name) => page.screenshot({ path: join(out, name) })

await page.evaluate(() => document.documentElement.classList.remove('theme-dark'))
await page.waitForTimeout(150)
await shot('lantern-shell-light.png')

await page.evaluate(() => document.documentElement.classList.add('theme-dark'))
await page.waitForTimeout(150)
await shot('lantern-shell-dark.png')

await page.evaluate(() => document.documentElement.classList.remove('theme-dark'))
await page.waitForTimeout(150)
await page.screenshot({ path: join(out, 'lantern-header-detail.png'), clip: { x: 0, y: 0, width: 820, height: 210 } })

const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }))
console.log('layout', JSON.stringify(size))
console.log('font', await page.evaluate(() => getComputedStyle(document.body).fontFamily))

await app.close()
console.log('ok')
