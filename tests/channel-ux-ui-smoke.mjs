import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { join, resolve, extname, relative } from 'node:path'
import { chromium } from 'playwright-core'
import { readResearchAuth } from '../desktop-dist/research-auth.mjs'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist'), output = join(root, 'output/channel-ux')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const cards = ['bilibili', 'jd'].map((source) => ({ id: crypto.randomUUID(), source, state: 'needs_login', message: '需要本人登录。', request: { action: 'search', sources: [source], query: '咖啡机' } }))
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const conversation = { id: crypto.randomUUID(), workspaceId: 'default', title: '咖啡机调研', createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', turnCount: 1,
      turns: [{ question: '帮我调研咖啡机', answer: '我会先继续查询其他已允许的资料。', tools: [], finished: true, channelRecoveries: cards }] }
    const snapshot = () => structuredClone({ workspaces: [workspace], conversations: [conversation], current: conversation, draftWorkspaceId: 'default' })
    const listeners = new Set()
    let active
    const emit = (id, event) => { for (const listener of listeners) listener(id, structuredClone(event)) }
    window.channelFixture = { checks: [], logins: [], replies: [], fail: false, holdCheck: false, checkState: 'ready',
      finish() { active.turn.finished = true; active.resolve(); active = undefined },
      fresh() {
        const card = { id: crypto.randomUUID(), source: 'xianyu', state: 'needs_login', message: '请登录', request: { action: 'search', query: '咖啡机' } }
        active.turn.channelRecoveries ??= []
        active.turn.channelRecoveries.push(card)
        emit(active.id, { type: 'channel_recovery', card })
      },
    }
    const status = () => ({ daemonRunning: true, profiles: [{ id: 'bound', label: '店知调研浏览器', connected: true }],
      channels: cards.map((card) => ({ source: card.source, label: card.source === 'jd' ? '京东' : 'B站', state: 'ready', implemented: true, actions: ['search'], profileId: 'bound', browserConnected: true, message: '已确认登录，可继续查询。' })) })
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question) {
        const turn = { runId: id, question, answer: '', tools: [], finished: false }
        conversation.turns.push(turn); conversation.turnCount++
        const promise = new Promise((resolve) => { active = { id, turn, resolve } })
        emit(id, { type: 'message_accepted', attachments: [], text: question })
        return promise
      },
      async respondChannel(input) {
        if (window.channelFixture.fail) throw new Error('模拟回复失败')
        window.channelFixture.replies.push(input)
        const card = conversation.turns.flatMap((turn) => turn.channelRecoveries ?? []).find((entry) => entry.id === input.cardId)
        card.submitted = true
        emit(input.runId, { type: 'channel_recovery', card })
        if (window.channelFixture.holdCheck) await new Promise((resolve) => { window.channelFixture.releaseCheck = resolve })
        if (input.choice === 'check') { card.state = window.channelFixture.checkState; card.message = '检查结果：' + card.state }
        if (input.choice === 'skip') { card.state = 'skipped'; card.message = '本次跳过。' }
        card.submitted = true
        emit(input.runId, { type: 'channel_recovery', card })
        if (input.mode === 'followup') return window.shopDesktop.send(input.runId, '继续原调研：' + input.note)
        active.turn.steering = [{ id: card.id, text: '渠道检查已完成，继续查询。', status: 'queued' }]
        emit(active.id, { type: 'steering', message: active.turn.steering[0] })
      },
      async cancel() { window.channelFixture.finish() },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: {
        async status() { return status() },
        async login(source) { window.channelFixture.logins.push(source); return status() },
        async check(source) { window.channelFixture.checks.push(source); return status() },
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const dock = page.getByLabel('待处理的调研渠道')
  await dock.waitFor()
  // Two channels wait at once, so the panel shows one tab per channel and no card lives in the transcript.
  assert.equal(await dock.getByRole('tab').count(), 2, 'one tab per pending channel')
  const b = dock.getByRole('tabpanel', { name: 'B站登录卡片' })
  await b.waitFor()
  const input = page.getByRole('textbox', { name: '经营问题' })
  await input.fill('继续整理其他来源')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('button', { name: '停止回复' }).waitFor()
  assert.equal(await input.isEnabled(), true)
  // Running work must not lock users out of connecting a research channel.
  const menu = page.getByRole('button', { name: '对话工具', exact: true })
  assert.equal(await menu.isEnabled(), true)
  await menu.click()
  assert.equal(await page.getByRole('menuitem', { name: '添加图片或 Excel 附件' }).isDisabled(), true)
  assert.equal(await page.getByRole('menuitemcheckbox', { name: '联网搜索' }).isDisabled(), true)
  await page.screenshot({ path: join(output, 'running-composer-menu.png') })
  await page.getByRole('menuitem', { name: '调研渠道', exact: true }).click()
  await page.getByRole('dialog', { name: '调研渠道', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '调研渠道', exact: true }).waitFor({ state: 'hidden' })
  // Opening the login page is a side action: it never messages the model.
  await b.getByRole('button', { name: '打开B站登录' }).click()
  assert.deepEqual(await page.evaluate(() => window.channelFixture.logins), ['bilibili'])
  assert.deepEqual(await page.evaluate(() => window.channelFixture.replies), [], 'opening login never messages the model')
  await page.screenshot({ path: join(output, 'login-dock.png') })
  // Option 1 + 发送 checks the login and steers the reply; the channel then leaves the dock.
  await b.getByRole('radio', { name: '我已登录，重新检查并继续' }).click()
  await b.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('已确认登录，助手继续原任务').waitFor()
  assert.equal(await dock.getByRole('tab').count(), 0, 'a single remaining channel drops the tab row')
  const jd = dock.getByRole('tabpanel', { name: '京东登录卡片' })
  await jd.waitFor()
  assert.equal((await page.evaluate(() => window.channelFixture.replies))[0].mode, 'steer')
  assert.equal((await page.evaluate(() => window.channelFixture.replies))[0].choice, 'check')
  // The dock collapses to one line and expands again without losing the pending channel.
  await dock.getByRole('button', { name: '收起登录卡片' }).click()
  const collapsed = page.getByRole('button', { name: '展开京东登录卡片' })
  await collapsed.click()
  await jd.waitFor()
  // A failed reply keeps the note, shows one alert line and leaves the channel answerable.
  await jd.getByRole('textbox', { name: '补充说明' }).fill('暂时无法扫码')
  await page.evaluate(() => { window.channelFixture.fail = true })
  await jd.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('模拟回复失败', { exact: true }).waitFor()
  assert.equal(await jd.getByRole('textbox', { name: '补充说明' }).inputValue(), '暂时无法扫码')
  // A new channel arrives while the panel is open: it gets its own tab, the typed note stays.
  await page.evaluate(() => window.channelFixture.fresh())
  assert.equal(await dock.getByRole('tab').count(), 2, 'the new channel joins the open panel')
  const fresh = dock.getByRole('tabpanel', { name: '闲鱼登录卡片' })
  await dock.getByRole('tab', { name: '闲鱼' }).click()
  await fresh.getByRole('textbox', { name: '补充说明' }).fill('任务结束时也要保留这段未发送说明')
  await page.evaluate(() => { window.channelFixture.fail = false; window.channelFixture.finish() })
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  await menu.click()
  assert.equal(await page.getByRole('menuitem', { name: '添加图片或 Excel 附件' }).isEnabled(), true)
  assert.equal(await page.getByRole('menuitemcheckbox', { name: '联网搜索' }).isEnabled(), true)
  await page.keyboard.press('Escape')
  assert.equal(await fresh.getByRole('textbox', { name: '补充说明' }).inputValue(), '任务结束时也要保留这段未发送说明')
  await dock.getByRole('tab', { name: '京东' }).click()
  await jd.getByRole('radio', { name: '这次跳过京东，先看其他来源' }).click()
  await jd.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByRole('button', { name: '停止回复' }).waitFor()
  assert.equal((await page.evaluate(() => window.channelFixture.replies)).at(-1).mode, 'followup')
  assert.equal((await page.evaluate(() => window.channelFixture.replies)).at(-1).choice, 'skip')
  await page.getByRole('button', { name: '停止回复' }).click()
  await page.setViewportSize({ width: 700, height: 800 })
  await page.screenshot({ path: join(output, 'narrow.png') })
  assert.deepEqual(errors, [])

  // Accepting a reply removes its card before a slow/unsuccessful login check completes.
  await page.reload()
  await dock.waitFor()
  await page.evaluate(() => { window.channelFixture.holdCheck = true; window.channelFixture.checkState = 'needs_login' })
  await dock.getByRole('tabpanel', { name: 'B站登录卡片' }).getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('已回复，助手继续处理', { exact: false }).waitFor()
  assert.equal(await dock.getByRole('tabpanel', { name: 'B站登录卡片' }).count(), 0)
  assert.equal(await dock.getByRole('tabpanel', { name: '京东登录卡片' }).count(), 1, 'other pending cards remain available')
  await page.evaluate(() => window.channelFixture.releaseCheck())
  await page.getByRole('button', { name: '停止回复' }).waitFor()
  assert.equal(await dock.getByRole('tabpanel', { name: 'B站登录卡片' }).count(), 0, 'failed login does not restore a consumed prompt')
  await page.getByRole('button', { name: '停止回复' }).click()
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  assert.equal(await dock.getByRole('tabpanel', { name: 'B站登录卡片' }).count(), 0, 'history refresh keeps the submitted card closed')
  assert.deepEqual(errors, [])

  // Exercise the exact compiled reader against controlled pages, without real accounts or network.
  const auth = await browser.newPage()
  let payload = { code: -101, data: { isLogin: false } }
  await auth.route('**/*', (route) => route.fulfill(route.request().url().includes('/x/web-interface/nav')
    ? { contentType: 'application/json', body: JSON.stringify(payload) }
    : { contentType: 'text/html', body: '<html><head><title>测试</title></head><body>公开内容</body></html>' }))
  await auth.goto('https://www.bilibili.com/')
  assert.equal(await auth.evaluate(readResearchAuth, 'bilibili'), 'needs_login')
  payload = { code: 0, data: { isLogin: true } }
  assert.equal(await auth.evaluate(readResearchAuth, 'bilibili'), 'ready')
  await auth.goto('https://www.jd.com/')
  assert.equal(await auth.evaluate(readResearchAuth, 'jd'), 'unknown', 'public homepage is not proof of login')
  await auth.setContent('<div id="ttbar-login"><span class="nickname">测试用户</span></div>')
  assert.equal(await auth.evaluate(readResearchAuth, 'jd'), 'ready')
  await auth.setContent('<input id="username" value="someone">')
  assert.equal(await auth.evaluate(readResearchAuth, 'suning'), 'unknown', 'a login form is not an authenticated account')
  await auth.setContent('<title>安全验证</title>')
  assert.equal(await auth.evaluate(readResearchAuth, 'jd'), 'verification_required')
  console.log('PASS: dock above the composer, one tab per channel, inline login, collapsed/expanded panel, trace line, failure retention, steering/followup, narrow layout and auth readers')
} finally { await browser?.close(); await new Promise((resolve) => server.close(resolve)) }
