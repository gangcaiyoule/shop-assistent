import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { ConversationStore } from '../desktop-dist/conversation-store.mjs'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'

// Render the actual four payloads from the successful model verification, through
// production persistence and Electron IPC, without making another model request.
const root = resolve(import.meta.dirname, '..')
const proof = JSON.parse(await readFile(join(root, 'docs/11.29/evidence/advanced-chart-sdk-live-verification.json'), 'utf8'))
assert.equal(proof.requiredChartsPassed, true)
assert.equal(proof.chartPayloads.length, 4)
const temporary = await mkdtemp(join(tmpdir(), 'shop-real-chart-ui-'))
const profile = join(temporary, 'profile'), output = join(root, 'output', 'advanced-chart-ui')
await Promise.all([mkdir(profile), mkdir(output, { recursive: true })])
const conversations = new ConversationStore(profile), artifacts = createArtifactStore(profile)
const { conversation } = await conversations.begin('把经营数据画成这四张交互图表。')
const scope = { workspaceId: 'default', conversationId: conversation.id, runId: randomUUID() }
const published = []
for (const chart of proof.chartPayloads) published.push(await artifacts.saveChart(scope, chart))
conversation.turns = [{ question: '把经营数据画成这四张交互图表。', answer: '四张交互图表已生成，可打开并选择数据继续提问。',
  tools: [], finished: true, charts: proof.chartPayloads, artifacts: published }]
await conversations.save(conversation)
const entry = join(temporary, 'offline-main.mjs')
await writeFile(entry, `process.loadEnvFile=()=>{};delete process.env.ANTHROPIC_API_KEY;delete process.env.ANTHROPIC_AUTH_TOKEN;await import(${JSON.stringify(pathToFileURL(join(root, 'desktop-dist/main.mjs')).href)});`)
const env = { ...process.env }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[key]
let app
const errors = []
try {
  app = await _electron.launch({ executablePath: electron, args: [entry, `--user-data-dir=${profile}`, '--force-device-scale-factor=1'], env, timeout: 30_000 })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('button', { name: '查看图表', exact: true }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: '查看图表', exact: true }).count(), 4)
  await page.getByRole('navigation', { name: '工作区' }).getByRole('button', { name: '分析图表', exact: true }).click()
  const charts = page.getByRole('region', { name: '分析图表', exact: true })
  const selector = charts.getByRole('combobox', { name: '会话图表 · 4 张', exact: true })
  await selector.waitFor()
  for (let index = 0; index < proof.chartPayloads.length; index++) {
    const chart = proof.chartPayloads[index]
    await selector.click()
    await page.getByRole('option', { name: `${index + 1}. ${chart.spec.title}`, exact: true }).click()
    await charts.getByRole('heading', { name: chart.spec.title, exact: true }).waitFor()
    const panels = chart.spec.panels?.length ?? 1
    await page.waitForFunction((count) => [...document.querySelectorAll('section[aria-label="分析图表"] .dianzhi-chart-panels .dianzhi-chart-plot canvas')].length === count, panels)
    assert.equal(await charts.locator('.dianzhi-chart-panels .dianzhi-chart-plot').count(), panels)
    assert.equal(await charts.getByRole('alert').count(), 0)
    await page.screenshot({ path: join(output, `0${index + 1}-chart.png`) })
  }
  await charts.locator('.dianzhi-chart-panels .dianzhi-chart-plot').first().focus()
  await page.keyboard.press('Home')
  await charts.getByRole('button', { name: '询问助手', exact: true }).click()
  const assistant = page.getByRole('region', { name: '店知助手', exact: true })
  await assistant.waitFor()
  const pending = assistant.locator('[aria-label="待发送的数据引用"]')
  await pending.waitFor()
  assert.equal(await pending.locator('li').count(), 1)
  assert.equal((await page.evaluate(() => window.shopDesktop.history())).current.id, conversation.id)
  await page.screenshot({ path: join(output, '05-chart-question.png') })
  assert.deepEqual(errors, [])
  const result = { passed: true, usedActualModelPayloads: true, source: 'advanced-chart-sdk-live-verification.json',
    chatCards: 4, galleryCharts: 4, renderedPanels: proof.chartPayloads.map((chart) => chart.spec.panels?.length ?? 1),
    chartSelectionAddedToAssistant: true, sameConversation: true, rendererErrors: 0, verifiedAt: new Date().toISOString() }
  await writeFile(join(root, 'docs/11.29/evidence/advanced-chart-electron-verification.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))
} finally {
  await app?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
  await rm(temporary, { recursive: true, force: true, maxRetries: 5 })
}
