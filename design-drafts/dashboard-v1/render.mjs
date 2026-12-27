import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'

const dir = dirname(fileURLToPath(import.meta.url))
const chrome = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browser = await chromium.launch({
  executablePath: chrome,
  headless: true,
  args: ['--font-render-hinting=none', '--disable-lcd-text', '--hide-scrollbars'],
})

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 840 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
  })
  const page = await context.newPage()
  await page.goto(pathToFileURL(join(dir, 'index.html')).href, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  const layout = await page.evaluate(() => {
    const box = (selector) => {
      const node = document.querySelector(selector)
      if (!node) return null
      const rect = node.getBoundingClientRect()
      return {
        top: Math.round(rect.top),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    }
    const content = document.querySelector('.content')
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const clipped = [...document.querySelectorAll('.vital, .sales, .materials, .channels, .page-footer')]
      .filter((node) => {
        const rect = node.getBoundingClientRect()
        return rect.right > window.innerWidth + 0.5 || rect.bottom > window.innerHeight + 0.5
      })
      .map((node) => node.className)
    return {
      viewport,
      documentOverflow: {
        x: document.documentElement.scrollWidth > viewport.width,
        y: document.documentElement.scrollHeight > viewport.height,
      },
      contentOverflowY: content ? content.scrollHeight > content.clientHeight : null,
      boxes: {
        pane: box('.pane'),
        vitals: box('.vitals'),
        mainGrid: box('.main-grid'),
        sales: box('.sales'),
        sideColumn: box('.side-column'),
        footer: box('.page-footer'),
      },
      clipped,
    }
  })
  console.log(JSON.stringify(layout, null, 2))
  await page.screenshot({ path: join(dir, 'dashboard-v1.png'), type: 'png' })
  console.log('Rendered', join(dir, 'dashboard-v1.png'))
} finally {
  await browser.close()
}
