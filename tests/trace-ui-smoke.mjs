import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

// Exercise the production renderer and real conversation hook with controlled SDK events.
const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend', 'dist')
const output = join(root, 'output', 'trace-smoke')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname))
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const clone = (value) => structuredClone(value)
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const openedReferences = []
    const researchResult = (refId, title) => ({ action: 'search', status: 'success', sourceResults: [{
      source: 'xiaohongshu', status: 'success', returnedCount: 1, completeness: 'unknown', warnings: [], fetchedAt: '2026-11-30T01:00:00Z',
      items: [{ refId, title, source: 'xiaohongshu', kind: 'note', url: 'https://www.xiaohongshu.com/explore/fixture' }],
    }] })
    const conversation = { id: 'trace-conversation', workspaceId: workspace.id, title: '核对文件并生成图表', createdAt: '2026-11-30T01:00:00Z', updatedAt: '2026-11-30T01:00:00Z', turnCount: 1, turns: [{
      question: '检查历史文件', answer: '历史文件检查已结束。', finished: true,
      tools: [{ call_id: 'legacy-done', tool: 'Bash', input: { command: 'echo legacy' }, result: 'LEGACY_OUTPUT', ok: true },
        { call_id: 'legacy-incomplete', tool: 'Read', input: { file_path: 'C:/fixtures/unfinished.txt' } },
        { call_id: 'legacy-research', tool: 'research', input: { action: 'search', query: '历史调研' }, ok: true,
          result: researchResult('00000000-0000-4000-8000-000000000001', '历史调研来源') },
        { call_id: 'legacy-jd', tool: 'research', input: { action: 'read', sources: ['jd'], kind: 'product' }, ok: true,
          result: { action: 'read', status: 'success', sourceResults: [{
            source: 'jd', status: 'success', scope: 'product_details', returnedCount: 1, completeness: 'partial', warnings: [], fetchedAt: '2026-11-30T01:00:00Z',
            items: [{ refId: '00000000-0000-4000-8000-000000000004', source: 'jd', kind: 'product', productId: '100123',
              title: '测试京东制冰机', url: 'https://item.jd.com/100123.html', shop: '测试设备旗舰店',
              price: { text: '¥899.00', currency: 'CNY', basis: 'page_display', conditions: '首单到手价' }, specs: { '产冰量': '45kg/天' } }],
          }] } }],
    }] }
    const summary = () => { const { turns, ...value } = conversation; return value }
    const snapshot = () => ({ workspaces: [workspace], draftWorkspaceId: workspace.id, conversations: [summary()], current: clone(conversation) })
    const listeners = new Set()
    let active
    const task = { id: 'trace-task', revision: 1, title: '经营数据巡检', prompt: '核对经营数据', workspaceId: workspace.id,
      schedule: { kind: 'daily', time: '09:00' }, timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: false,
      createdAt: conversation.createdAt, updatedAt: conversation.createdAt }
    const run = { id: 'trace-task-run', taskId: task.id, taskTitle: task.title, taskRevision: 1, snapshot: task,
      trigger: 'manual', status: 'failed', scheduledAt: task.createdAt, startedAt: task.createdAt, finishedAt: task.createdAt,
      output: '本次未能读取源文件，请检查文件位置。', error: '源文件不存在。',
      tools: [{ call_id: 'task-failed', tool: 'Read', input: { file_path: 'C:/fixtures/missing.csv' }, ok: false, result: 'TASK_ERROR_DETAIL' }] }
    const emit = (event) => {
      const turn = active.turn
      if (event.type === 'assistant_final') {
        const last = turn.parts.at(-1)
        if (last?.type === 'text') last.final = true
      } else if (event.type === 'assistant_delta') {
        turn.answer += event.text
        const last = turn.parts.at(-1)
        if (last?.type === 'text') last.text += event.text
        else turn.parts.push({ type: 'text', text: event.text })
      } else if (event.type === 'tool_progress') {
        Object.assign(turn.tools.find((call) => call.call_id === event.call_id), { elapsedSeconds: event.elapsedSeconds })
      } else {
        const { type, ...call } = event
        const index = turn.tools.findIndex((item) => item.call_id === call.call_id)
        if (index < 0) { turn.tools.push(call); turn.parts.push({ type: 'tool', call_id: call.call_id }) }
        else turn.tools[index] = { ...turn.tools[index], ...call }
      }
      for (const listener of listeners) listener(active.id, clone(event))
    }
    window.traceFixture = { emit, researchResult, openedReferences, rejectOpen: false,
      finish() { active.turn.finished = true; active.resolve(); active = undefined },
    }
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question) {
        const turn = { question, answer: '', tools: [], parts: [], finished: false }
        conversation.turns.push(turn); conversation.turnCount++
        const promise = new Promise((resolve, reject) => { active = { id, turn, resolve, reject } })
        for (const listener of listeners) {
          listener(id, { type: 'conversation_started', conversation: summary() })
          listener(id, { type: 'message_accepted', attachments: [] })
        }
        return promise
      },
      async cancel() {
        for (const call of active.turn.tools.filter((call) => call.result === undefined)) {
          emit({ type: 'tool_result', ...call, ok: false, result: { error: '调用已中断。' } })
        }
        active.turn.error = '已停止回复。'; active.reject(new Error('已停止回复。')); active = undefined
      },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: { async listWorkbooks() { return { ok: true, data: [] } } },
      research: {
        async status() { return { channels: [], profiles: [], daemonRunning: false } },
        async openReference(refId) {
          openedReferences.push(refId)
          if (window.traceFixture.rejectOpen) throw new Error('引用已失效，请重新搜索。')
          return { channels: [], profiles: [], daemonRunning: false }
        },
      },
      tasks: { async list() { return [clone(task)] }, async runs() { return [clone(run)] }, onEvent() { return () => {} } },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const composer = page.getByRole('textbox', { name: '经营问题' })
  await composer.waitFor()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="经营问题"]')?.disabled)
  const group = (id) => page.locator(`[data-tool-group="${id}"]`)
  const groupToggle = (id) => group(id).locator(':scope > [data-slot="trace-collapsible-trigger"]')
  const rowToggle = (id) => page.locator(`[data-tool-call="${id}"] > [data-slot="trace-collapsible-trigger"]`)
  const expanded = async (toggle, value) => assert.equal(await toggle.getAttribute('aria-expanded'), String(value))
  const emit = (event) => page.evaluate((event) => window.traceFixture.emit(event), event)
  const start = async (id, tool, input) => emit({ type: 'tool_start', call_id: id, tool, input })
  const result = async (id, tool, input, value, ok = true) => emit({ type: 'tool_result', call_id: id, tool, input, result: value, ok })
  const noOverflow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)

  const processToggle = () => page.locator('[data-process] > [data-slot="trace-collapsible-trigger"]')
  await expanded(processToggle().first(), false)
  await processToggle().first().click()
  await expanded(groupToggle('legacy-done'), false)
  await groupToggle('legacy-done').click()
  await rowToggle('legacy-incomplete').waitFor()
  assert.match(await rowToggle('legacy-incomplete').innerText(), /未完成/)
  assert.equal(await group('legacy-done').locator('[data-status="running"]').count(), 0)
  await rowToggle('legacy-research').click()
  await page.getByRole('button', { name: '历史调研来源', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.traceFixture.openedReferences), ['00000000-0000-4000-8000-000000000001'])
  assert.match(await rowToggle('legacy-jd').innerText(), /读取调研资料/)
  await rowToggle('legacy-jd').click()
  await group('legacy-done').getByText('展示价：¥899.00 · 店铺：测试设备旗舰店', { exact: true }).waitFor()
  await group('legacy-done').getByText('价格条件：首单到手价', { exact: true }).waitFor()
  await group('legacy-done').getByText('规格：产冰量：45kg/天', { exact: true }).waitFor()
  await page.getByRole('button', { name: '测试京东制冰机', exact: true }).click()
  assert.equal(await page.evaluate(() => window.traceFixture.openedReferences.at(-1)), '00000000-0000-4000-8000-000000000004')
  await groupToggle('legacy-done').click()
  console.log('PASS: legacy history uses a collapsed group and unfinished calls do not keep spinning')
  console.log('PASS: JD product details retain price, conditions, specs and actionable references inside the shared trace group')

  await composer.fill('核对文件并生成图表')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  await emit({ type: 'assistant_delta', text: '我先核对工作簿结构，再生成销售趋势图。' })
  const readInput = { file_path: 'C:/fixtures/sales.xlsx', description: '核对工作簿结构' }
  await start('read-1', 'Read', readInput)
  await result('read-1', 'Read', readInput, 'WORKBOOK_STRUCTURE')
  const researchInput = { action: 'search', sources: ['xiaohongshu'], query: '咖啡店反馈' }
  await start('research-1', 'research', researchInput)
  const researchValue = await page.evaluate(() => window.traceFixture.researchResult('00000000-0000-4000-8000-000000000002', '咖啡店反馈样本'))
  await result('research-1', 'research', researchInput, researchValue)
  const closedInput = { command: 'cd "C:/fixtures/very-long-private-path" && python first.py', description: '检查日期与金额字段' }
  const openInput = { command: 'python second.py', description: '验证图表数据' }
  await start('closed-failure', 'Bash', closedInput)
  await start('open-failure', 'Bash', openInput)
  await expanded(groupToggle('read-1'), false)
  assert.equal(await page.locator('[data-tool-call="closed-failure"]').isVisible(), false)
  assert.equal(await groupToggle('read-1').innerText().then((text) => text.includes('python')), false)
  await groupToggle('read-1').click()
  await rowToggle('open-failure').click()
  await result('closed-failure', 'Bash', closedInput, 'CLOSED_ERROR_TRACEBACK', false)
  await result('open-failure', 'Bash', openInput, 'OPEN_ERROR_TRACEBACK', false)
  await page.getByText('2 次失败', { exact: true }).waitFor()
  await expanded(rowToggle('closed-failure'), false)
  await expanded(rowToggle('open-failure'), true)
  assert.equal(await page.getByText('CLOSED_ERROR_TRACEBACK', { exact: true }).isVisible(), false)
  await page.getByText('OPEN_ERROR_TRACEBACK', { exact: true }).waitFor()
  await rowToggle('open-failure').click()
  await rowToggle('read-1').click()
  await groupToggle('read-1').click()
  await expanded(groupToggle('read-1'), false)
  await group('read-1').getByRole('region', { name: '工具执行记录' }).waitFor({ state: 'hidden' })
  await groupToggle('read-1').click()
  await expanded(rowToggle('read-1'), true)
  await expanded(rowToggle('open-failure'), false)
  await rowToggle('closed-failure').click()
  await page.getByRole('button', { name: '复制Bash 命令', exact: true }).first().click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), closedInput.command)
  await rowToggle('closed-failure').click()
  await page.getByText('CLOSED_ERROR_TRACEBACK', { exact: true }).waitFor({ state: 'hidden' })
  assert.match(await rowToggle('research-1').innerText(), /搜索调研资料/)
  await rowToggle('research-1').click()
  await page.getByRole('button', { name: '咖啡店反馈样本', exact: true }).click()
  assert.equal(await page.evaluate(() => window.traceFixture.openedReferences.at(-1)), '00000000-0000-4000-8000-000000000002')
  await page.evaluate(() => { window.traceFixture.rejectOpen = true })
  await page.getByRole('button', { name: '咖啡店反馈样本', exact: true }).click()
  await page.getByText('引用已失效，请重新搜索。', { exact: true }).waitFor()
  await expanded(rowToggle('research-1'), true)
  await page.evaluate(() => { window.traceFixture.rejectOpen = false })
  console.log('PASS: failures never force either disclosure open; explicit choices and full command copying survive group collapse')
  console.log('PASS: research sources remain actionable in both legacy and streamed groups, including reference errors')

  await emit({ type: 'assistant_delta', text: '\n\n日期范围已核对，接下来修正绘图方式并生成趋势图。' })
  const chartInput = { command: 'python chart.py', description: '生成销售趋势图' }
  await start('chart-1', 'Bash', chartInput)
  await emit({ type: 'tool_progress', call_id: 'chart-1', elapsedSeconds: 18 })
  await page.getByText('18 秒', { exact: true }).waitFor()
  await expanded(groupToggle('chart-1'), false)
  await expanded(groupToggle('read-1'), true)
  assert.equal(await group('read-1').locator('[data-status="running"]').count(), 0)
  assert.equal(await page.locator('[data-tool-group]').count(), 3)
  const order = await page.locator('.assistant-content').last().evaluate((node) => [...node.children].map((child) => child.hasAttribute('data-tool-group') ? child.getAttribute('data-tool-group') : child.textContent))
  assert.match(order[0], /我先核对/)
  assert.equal(order[1], 'read-1')
  assert.match(order[2], /接下来修正/)
  assert.equal(order[3], 'chart-1')
  await page.screenshot({ path: join(output, 'running-wide.png') })
  for (let index = 0; index < 28; index++) {
    const id = `extra-${index}`
    await start(id, 'Read', { file_path: `C:/fixtures/samples/样本-${index}.csv` })
    await result(id, 'Read', { file_path: `C:/fixtures/samples/样本-${index}.csv` }, 'SAMPLE_ROW')
  }
  await groupToggle('legacy-done').click()
  await rowToggle('legacy-done').click()
  const viewport = page.locator('.diagnosis-viewport')
  await page.waitForFunction(() => {
    const node = document.querySelector('.diagnosis-viewport')
    return node.scrollHeight - node.clientHeight > 50
  })
  await viewport.evaluate(async (node) => {
    await Promise.all(node.getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {})))
    node.scrollTo({ top: node.scrollHeight, behavior: 'instant' })
  })
  const viewportBox = await viewport.boundingBox()
  // Use the content gutter, away from both the native scrollbar and nested tool scrollports.
  await page.mouse.move(viewportBox.x + 20, viewportBox.y + 30)
  await page.mouse.wheel(0, -2000)
  await page.waitForFunction(() => document.querySelector('.diagnosis-viewport').scrollTop <= 1)
  await result('chart-1', 'Bash', chartInput, 'CHART_CREATED')
  await groupToggle('chart-1').getByText('正在整理结果', { exact: true }).waitFor()
  await emit({ type: 'assistant_delta', text: '\n\n图表已生成，统计范围为上传工作簿中的全部记录。' })
  assert.equal(await page.locator('[data-process]').count(), 1, 'progress text must not prematurely collapse the active turn')
  await emit({ type: 'assistant_final', text: '图表已生成，统计范围为上传工作簿中的全部记录。' })
  await expanded(processToggle().last(), false)
  await group('read-1').waitFor({ state: 'hidden' })
  assert.ok(await viewport.evaluate((node) => node.scrollTop) <= 5, 'automatic process collapse must preserve a reader at earlier content')
  await page.getByText('图表已生成，统计范围为上传工作簿中的全部记录。', { exact: true }).waitFor()
  await processToggle().last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(output, 'process-collapsed.png') })
  await processToggle().last().focus()
  await page.keyboard.press('Enter')
  await groupToggle('read-1').waitFor()
  // Keyboard focus intentionally scrolls the disclosure into view. Return to the
  // earlier history before checking that the completion refresh preserves it.
  await viewport.evaluate(async (node) => {
    await Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})))
    node.scrollTo({ top: 0, behavior: 'instant' })
  })
  await page.mouse.move(viewportBox.x + 20, viewportBox.y + 30)
  await page.mouse.wheel(0, -2000)
  await page.waitForFunction(() => document.querySelector('.diagnosis-viewport').scrollTop <= 1)
  await page.evaluate(() => window.traceFixture.finish())
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  await expanded(processToggle().last(), true)
  await expanded(groupToggle('read-1'), true)
  await expanded(rowToggle('read-1'), true)
  await expanded(rowToggle('closed-failure'), false)
  await expanded(groupToggle('chart-1'), false)
  assert.equal(await page.locator('[data-status="running"]').count(), 0)
  assert.ok(await viewport.evaluate((node) => node.scrollTop) <= 5, 'finishing and reloading history should not pull a reader away from earlier content')
  await groupToggle('legacy-done').click()
  await group('legacy-done').getByRole('region', { name: '工具执行记录' }).waitFor({ state: 'hidden' })
  await groupToggle('chart-1').click()
  const records = group('chart-1').getByRole('region', { name: '工具执行记录' })
  assert.equal(await records.evaluate((node) => node.scrollHeight > node.clientHeight && node.clientHeight <= Math.min(400, innerHeight / 2)), true)
  await records.focus()
  await page.keyboard.press('End')
  assert.ok(await records.evaluate((node) => node.scrollTop) > 0)
  await noOverflow()
  await page.screenshot({ path: join(output, 'expanded-wide.png') })
  await groupToggle('chart-1').click()
  await groupToggle('read-1').click()
  await group('chart-1').getByRole('region', { name: '工具执行记录' }).waitFor({ state: 'hidden' })
  await group('read-1').getByRole('region', { name: '工具执行记录' }).waitFor({ state: 'hidden' })
  await page.screenshot({ path: join(output, 'collapsed-wide.png') })
  await page.setViewportSize({ width: 700, height: 850 })
  await noOverflow()
  await page.screenshot({ path: join(output, 'collapsed-narrow.png') })
  console.log('PASS: text separates groups; real elapsed and settling states; refresh preserves choices; long records scroll by keyboard; narrow layout fits')

  await composer.fill('执行一个需要停止的任务')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  await start('cancelled-call', 'Bash', { command: 'long-running-command', description: '检查较大的数据文件' })
  await groupToggle('cancelled-call').waitFor()
  await page.getByRole('button', { name: '停止回复', exact: true }).click()
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  await expanded(processToggle().last(), false)
  await processToggle().last().click()
  await expanded(groupToggle('cancelled-call'), false)
  assert.equal(await group('cancelled-call').locator('[data-status="running"]').count(), 0)
  console.log('PASS: cancellation settles the group without opening its error output')

  // Match the JD failure reported in the desktop UI, including history refresh.
  await composer.fill('查询京东蓬松水价格')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await page.getByRole('button', { name: '停止回复', exact: true }).waitFor()
  const sourcesInput = { action: 'sources' }
  await start('jd-sources', 'research', sourcesInput)
  await result('jd-sources', 'research', sourcesInput, { action: 'sources', status: 'success', sourceResults: [] })
  const jdInput = { action: 'search', sources: ['jd'], kind: 'product', query: '蓬松水', limit: 20 }
  await start('jd-failure', 'research', jdInput)
  await expanded(groupToggle('jd-sources'), false)
  // Even opening the group while waiting must not opt into the child's details.
  await groupToggle('jd-sources').click()
  await expanded(rowToggle('jd-failure'), false)
  await result('jd-failure', 'research', jdInput, {
    action: 'search', status: 'failed', sourceResults: [{
      source: 'jd', status: 'failed', returnedCount: 0, completeness: 'unknown', items: [], warnings: [],
      error: { code: 'BROWSER_DISCONNECTED', message: '所选浏览器已断开，请打开专用浏览器并刷新连接。' },
    }],
  }, false)
  await expanded(groupToggle('jd-sources'), true)
  await expanded(rowToggle('jd-failure'), false)
  assert.equal(await group('jd-sources').getByText('调用参数 · research', { exact: true }).isVisible(), false)
  await page.evaluate(() => window.traceFixture.finish())
  await page.getByRole('button', { name: '发送问题', exact: true }).waitFor()
  await expanded(rowToggle('jd-failure'), false)
  await groupToggle('jd-sources').click()
  await expanded(groupToggle('jd-sources'), false)
  console.log('PASS: JD browser disconnect never opens research details, including an already open group and history refresh')

  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '更多操作：经营数据巡检', exact: true }).click()
  await page.getByRole('menuitem', { name: '记录', exact: true }).click()
  await groupToggle('task-failed').waitFor()
  await expanded(groupToggle('task-failed'), false)
  await groupToggle('task-failed').click()
  await expanded(rowToggle('task-failed'), false)
  await rowToggle('task-failed').click()
  await page.getByText('TASK_ERROR_DETAIL', { exact: true }).waitFor()
  await page.getByRole('button', { name: '收起详情', exact: true }).click()
  await groupToggle('task-failed').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '查看详情', exact: true }).click()
  await expanded(groupToggle('task-failed'), true)
  await expanded(rowToggle('task-failed'), true)
  await noOverflow()
  await page.screenshot({ path: join(output, 'task-trace.png') })
  assert.deepEqual(errors, [])
  console.log('PASS: task records share the disclosure behavior, preserve choices after closing the record, and have no renderer errors')
  console.log('Screenshots:', output)
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
