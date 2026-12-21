// Render a 1920×1080 design draft to PNG and run layout checks.
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const [, , inputArg, outputArg] = process.argv
if (!inputArg || !outputArg) {
  console.error('Usage: node render.mjs <input.html> <output.png>')
  process.exit(1)
}

const root = process.cwd()
const input = path.resolve(root, inputArg)
const output = path.resolve(root, outputArg)

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
await page.goto(pathToFileURL(input).href, { waitUntil: 'load' })
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(250)

const report = await page.evaluate(() => {
  const slide = document.querySelector('.slide')
  const sr = slide.getBoundingClientRect()
  const issues = []
  if (slide.scrollWidth > slide.clientWidth + 1) issues.push(`slide overflow-x ${slide.scrollWidth}>${slide.clientWidth}`)
  if (slide.scrollHeight > slide.clientHeight + 1) issues.push(`slide overflow-y ${slide.scrollHeight}>${slide.clientHeight}`)
  for (const el of slide.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.top < sr.top - 1 || r.bottom > sr.bottom + 1) {
      issues.push(`${el.tagName}.${el.className} outside slide: ${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}`)
    }
    if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) {
      issues.push(`${el.tagName}.${el.className} clipped: ${el.scrollWidth}x${el.scrollHeight} vs ${el.clientWidth}x${el.clientHeight}`)
    }
  }
  const font = getComputedStyle(document.body).fontFamily
  return { issues, font, titleFont: document.fonts.check('750 46px "Noto Sans SC"') }
})
console.log(JSON.stringify(report, null, 2))
await page.screenshot({ path: output, fullPage: false })
await browser.close()
