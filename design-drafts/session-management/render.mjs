import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = import.meta.dirname
const shots = join(here, 'shots')
await mkdir(shots, { recursive: true })

const executablePath = join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1248', 'chrome-win64', 'chrome.exe')
const browser = await chromium.launch({ executablePath, headless: true })

const states = [
  ['menu', '01-right-click-menu.png'],
  ['rename', '02-inline-rename.png'],
  ['delete', '03-delete-confirmation.png'],
  ['drag', '04-drag-reorder.png'],
]

try {
  const mockUrl = pathToFileURL(join(here, 'mock.html')).href
  for (const [state, file] of states) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })
    const page = await context.newPage()
    await page.goto(`${mockUrl}?state=${state}`, { waitUntil: 'load' })
    await page.waitForFunction(() => document.documentElement.dataset.ready === 'true')
    await page.waitForTimeout(180)
    if (state === 'rename') {
      await page.locator('.rename-input').evaluate((input) => {
        input.focus({ preventScroll: true })
        input.setSelectionRange(0, input.value.length)
      })
      await page.waitForTimeout(80)
    }
    await page.screenshot({ path: join(shots, file), animations: 'disabled' })
    console.log(`rendered ${state}`)
    await context.close()
  }

  const context = await browser.newContext({ viewport: { width: 2400, height: 1600 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await page.goto(pathToFileURL(join(here, 'overview.html')).href, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0))
  await page.waitForTimeout(180)
  await page.screenshot({ path: join(here, 'session-management-overview.png'), fullPage: true, animations: 'disabled' })
  const size = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }))
  console.log(`rendered overview ${size.width}x${size.height}`)
  await context.close()
} finally {
  await browser.close()
}
