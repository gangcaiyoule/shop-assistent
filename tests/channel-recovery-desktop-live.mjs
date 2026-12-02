import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const profile = await mkdtemp(join(tmpdir(), 'shop-channel-recovery-'))
const output = join(root, 'output/channel-ux')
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
    window.channelLiveBash = false
    window.shopDesktop.onEvent((_id, event) => { if (event.type === 'tool_start' && event.tool === 'Bash') window.channelLiveBash = true })
  })
  const input = page.getByRole('textbox', { name: '经营问题' })
  await input.fill('这是联调：先调用 research，action=search，sources=["bilibili"]，kind=video，query=咖啡机。即使渠道不可用也继续调用一次 Bash 执行 sleep 10，等它完成再回复。不要等我登录，不要查询其他来源。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  const card = page.getByLabel('B站登录卡片')
  await card.waitFor({ timeout: 90_000 })
  await page.waitForFunction(() => window.channelLiveBash, { timeout: 90_000 })
  assert.equal(await input.isEnabled(), true, 'the login card must not block the task or composer')
  await card.getByRole('button', { name: '添加说明（可选）' }).click()
  await card.getByRole('textbox').fill('收到检查结果后只回复 CHANNEL_STEER_ACK，不要查询其他渠道。')
  await card.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByLabel('已接入的引导消息').waitFor({ timeout: 90_000 })
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 90_000 })
  let snapshot = await page.evaluate(() => window.shopDesktop.history())
  const first = snapshot.current.turns.at(-1)
  assert.equal(first.channelRecoveries.length, 1)
  assert.equal(first.channelRecoveries[0].state, 'not_configured')
  assert.equal(first.channelRecoveries[0].submitted, false, 'an unresolved check must leave the card actionable')
  assert.equal(first.steering.at(-1).status, 'received')
  assert.match(first.answer, /CHANNEL_STEER_ACK/)
  await page.screenshot({ path: join(output, 'desktop-steering.png') })
  await card.getByRole('radio', { name: '这次跳过', exact: true }).click()
  await card.getByRole('textbox').fill('现在只回复 CHANNEL_SKIP_ACK，不要调用工具。')
  await card.getByRole('button', { name: '发送', exact: true }).click()
  await card.getByText(/回复已发送给助手/).waitFor()
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 90_000 })
  snapshot = await page.evaluate(() => window.shopDesktop.history())
  assert.equal(snapshot.current.turns[0].channelRecoveries[0].state, 'skipped')
  assert.equal(snapshot.current.turns[0].channelRecoveries[0].submitted, true)
  assert.match(snapshot.current.turns.at(-1).answer, /CHANNEL_SKIP_ACK/)

  await input.fill('再做一次独立联调：只调用 research，action=search，sources=["jd"]，kind=product，query=咖啡机。返回后只报告实际状态，不要等我操作，也不要查询其他来源。')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  const jd = page.getByLabel('京东登录卡片')
  await jd.waitFor({ timeout: 90_000 })
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 90_000 })
  const count = (await page.evaluate(() => window.shopDesktop.history())).current.turns.length
  await jd.getByRole('radio', { name: '这次跳过', exact: true }).click()
  await jd.getByRole('button', { name: '添加说明（可选）' }).click()
  await jd.getByRole('textbox').fill('不用调用工具，只回复 CHANNEL_FOLLOWUP_ACK。')
  await jd.getByRole('button', { name: '发送', exact: true }).click()
  await jd.getByText(/回复已发送给助手/).waitFor()
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor({ timeout: 90_000 })
  snapshot = await page.evaluate(() => window.shopDesktop.history())
  assert.equal(snapshot.current.turns.length, count + 1)
  assert.match(snapshot.current.turns.at(-1).answer, /CHANNEL_FOLLOWUP_ACK/)
  assert.equal(snapshot.current.turns.at(-2).channelRecoveries[0].submitted, true)
  const duplicate = await page.evaluate(async ({ conversationId, cardId }) => {
    try { await window.shopDesktop.respondChannel({ conversationId, cardId, responseId: crypto.randomUUID(), runId: crypto.randomUUID(), mode: 'followup', choice: 'skip', note: '' }); return false }
    catch { return true }
  }, { conversationId: snapshot.current.id, cardId: snapshot.current.turns.at(-2).channelRecoveries[0].id })
  assert.equal(duplicate, true)
  assert.deepEqual(errors, [])
  await page.screenshot({ path: join(output, 'desktop-followup.png') })
  console.log('PASS: actual research failure → login card → task continues → explicit card response → SDK steering; completed task resumes once and duplicate reply is rejected')
} finally { await app?.close() }
