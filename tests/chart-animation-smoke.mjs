import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { createAdvancedChartFixtures } from './fixtures/advanced-chart-fixtures.mjs'

// Run the real workspace, React effects, ResizeObserver and ECharts in Electron.
const root = resolve(import.meta.dirname, '..')
const { createServer } = await import(pathToFileURL(join(root, 'frontend/node_modules/vite/dist/node/index.js')).href)
const name = `chart-animation-test-${randomUUID()}`
const html = join(root, 'frontend', `${name}.html`)
const source = join(root, 'frontend', `${name}.tsx`)
const temporary = await mkdtemp(join(tmpdir(), 'shop-chart-animation-'))
let server, app
try {
  await writeFile(html, `<html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
  await writeFile(source, `
import React, { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { getInstanceByDom } from 'echarts/core'
import { ChartWorkspace } from './src/desktop/charts/chart-workspace'
import './src/index.css'
const fixtures = ${JSON.stringify(createAdvancedChartFixtures())}
window.chartInstance = () => { const node = document.querySelector('.dianzhi-chart-plot'); return node && getInstanceByDom(node) }
function Harness() {
  const [active, setActive] = useState(false)
  const [tick, setTick] = useState(0)
  window.setChartActive = setActive
  window.rerenderChart = () => setTick(value => value + 1)
  return <div style={{width: 1000}} data-tick={tick}><div hidden={!active}>
    <ChartWorkspace active={active} payload={fixtures[0]} charts={fixtures.map(chart => ({chart}))}
      resolveSource={() => undefined} onLocateSource={() => {}} onGoToData={() => {}} />
  </div></div>
}
createRoot(document.getElementById('root')).render(<StrictMode><Harness /></StrictMode>)
`)
  server = await createServer({ root: join(root, 'frontend'), configFile: join(root, 'frontend/vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false } })
  await server.listen()
  const address = server.httpServer.address()
  const entry = join(temporary, 'main.cjs')
  await writeFile(entry, `const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => { const win = new BrowserWindow({ show: false, width: 1200, height: 1000, webPreferences: { backgroundThrottling: false } }); win.loadURL('http://127.0.0.1:${address.port}/${name}.html') });`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: electron, args: [entry, `--user-data-dir=${join(temporary, 'profile')}`], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()) })
  await page.waitForFunction(() => window.setChartActive !== undefined).catch(async error => { console.error(await page.evaluate(() => ({url: location.href, html: document.documentElement.outerHTML.slice(0, 2500)}))); throw error })
  assert.equal(await page.locator('canvas').count(), 0, 'hidden workspace must defer initialization')
  const checkEntry = async () => {
    await page.waitForFunction(() => {
      const chart = window.chartInstance()
      return chart && chart.getOption().animation === true && !chart.getZr().animation.isFinished()
    }, null, { timeout: 5000, polling: 10 })
    await page.waitForFunction(() => window.chartInstance()?.getZr().animation.isFinished())
  }
  await page.evaluate(() => window.setChartActive(true))
  await checkEntry()
  const tabs = page.getByRole('radiogroup', { name: '切换会话图表' }).getByRole('radio')
  for (const index of [1, 0, 2, 0, 3, 0]) {
    await tabs.nth(index).click()
    await checkEntry()
  }
  await page.evaluate(() => {
    const chart = window.chartInstance()
    window.chartWrites = 0
    const original = chart.setOption.bind(chart)
    chart.setOption = (...args) => { window.chartWrites++; return original(...args) }
    window.rerenderChart()
  })
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => window.chartWrites), 0, 'unrelated rerenders must not interrupt animation')
  const plot = page.locator('.dianzhi-chart-plot').first()
  await plot.focus()
  await page.keyboard.press('Home')
  await page.waitForFunction(() => window.chartInstance().getOption().animation === false)
  const legend = page.getByRole('group', { name: '图例筛选' }).getByRole('button').first()
  await legend.click()
  await page.waitForFunction(() => Object.values(window.chartInstance().getOption().legend[0].selected).includes(false))
  assert.equal(await page.evaluate(() => window.chartInstance().getOption().animation), false)
  const previousId = await page.evaluate(() => window.chartInstance().id)
  await page.evaluate(() => window.setChartActive(false))
  await page.waitForFunction(() => !window.chartInstance())
  await page.evaluate(() => window.setChartActive(true))
  await checkEntry()
  assert.notEqual(await page.evaluate(() => window.chartInstance().id), previousId)
  assert.equal(await legend.getAttribute('aria-pressed'), 'false', 'legend state survives reopening')
  assert.ok(await page.getByRole('button', { name: '取消图表选择' }).count(), 'selection survives reopening')
  assert.deepEqual(errors, [])
  console.log('PASS: deferred initialization, entry animation, A/B/A and multi-panel switching, unrelated rerenders, selection/legend updates, reopening with state preserved (React StrictMode).')
} finally {
  await app?.close()
  await server?.close()
  await Promise.all([unlink(html).catch(() => {}), unlink(source).catch(() => {})])
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
  await rm(temporary, { recursive: true, force: true, maxRetries: 5 })
}
