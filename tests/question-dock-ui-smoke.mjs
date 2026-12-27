import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'frontend/dist')
const output = join(root, 'output/question-dock')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname)
    assert.ok(!relative(dist, path).startsWith('..'))
    const target = extname(path) ? path : join(path, 'index.html')
    response.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(target)] ?? 'application/octet-stream')
    response.end(await readFile(target))
  } catch { response.writeHead(404).end() }
})
let browser
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const workspace = { id: 'default', name: '默认工作目录', path: 'C:/fixtures', available: true, isDefault: true }
    const conversation = { id: 'question-ui', workspaceId: 'default', title: '饮品创新调研', createdAt: '2026-12-27T11:00:00Z', updatedAt: '2026-12-27T11:00:00Z', turnCount: 0, turns: [] }
    const snapshot = () => structuredClone({ workspaces: [workspace], draftWorkspaceId: 'default', conversations: [conversation], current: conversation })
    const listeners = new Set()
    let active
    const emit = (event) => { for (const listener of listeners) listener(active.id, structuredClone(event)) }
    const first = {
      id: '11111111-1111-4111-8111-111111111111', state: 'waiting',
      questions: [{
        id: 'store-type', header: '店铺画像', description: '这会决定后面用哪个客群和价格带来筛选新品。',
        question: '你的店在哪里、属于哪种类型？',
        options: [
          { label: '一二线社区咖啡店', description: '居民区或社区街边，熟客和日常复购为主' },
          { label: '社区奶茶 / 茶饮店', description: '奶茶、果茶、纯茶为主，熟客复购' },
          { label: '写字楼 / 园区店', description: '上班族为主，通勤和午间高峰明显' },
          { label: '县城或乡镇店', description: '下沉市场，价格敏感度通常更高' },
          { label: '商圈 / 景区店', description: '游客或逛街客为主，偏尝鲜与打卡' },
        ],
      }],
    }
    const second = {
      id: '22222222-2222-4222-8222-222222222222', state: 'waiting',
      questions: [{
        id: 'goal', header: '经营目标', description: '先确定一个主要目标，后面的方向卡会围绕它排序。',
        question: '这次上新最想解决什么？',
        options: [
          { label: '补热饮', description: '增加秋冬可以点的热饮选择' },
          { label: '补非咖啡因', description: '给下午和晚上不想喝咖啡的人一个选择' },
          { label: '补低价带', description: '增加一个 18–22 元的入门选择' },
        ],
      }],
    }
    window.questionDockFixture = { sent: [], answers: [], first, second }
    window.shopDesktop = {
      async history() { return snapshot() },
      async send(id, question) {
        window.questionDockFixture.sent.push(question)
        active = { id }
        emit({ type: 'message_accepted', attachments: [], text: question })
        emit({ type: 'tool_start', call_id: 'ask-1', tool: 'ask_user_question', input: { questions: first.questions } })
        emit({ type: 'user_question', card: first })
        return new Promise(() => {})
      },
      async answerQuestion(input) {
        window.questionDockFixture.answers.push(structuredClone(input))
        if (input.cardId === first.id) {
          emit({ type: 'user_question', card: { ...first, state: 'answered', answers: input.answers } })
          emit({ type: 'tool_result', call_id: 'ask-1', tool: 'ask_user_question', input: { questions: first.questions }, result: { answers: input.answers }, ok: true })
          setTimeout(() => {
            emit({ type: 'tool_start', call_id: 'ask-2', tool: 'ask_user_question', input: { questions: second.questions } })
            emit({ type: 'user_question', card: second })
          }, 25)
        } else if (input.cardId === second.id) {
          emit({ type: 'user_question', card: { ...second, state: 'answered', answers: input.answers } })
          emit({ type: 'tool_result', call_id: 'ask-2', tool: 'ask_user_question', input: { questions: second.questions }, result: { answers: input.answers }, ok: true })
          emit({ type: 'assistant_delta', text: '收到，我继续调研。' })
        }
      },
      async cancel() {},
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      data: { async listWorkbooks() { return { ok: true, data: [] } }, async readSheetPage() { return { ok: true, data: { sheet: null } } } },
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const input = page.getByRole('textbox', { name: '经营问题' })
  await input.fill('用饮品创新雷达帮我看看秋冬能上什么新品')
  await input.press('Enter')

  const card = page.locator('.question-card')
  await card.waitFor()
  assert.equal(await page.locator('.diagnosis-chat .composer').count(), 0, 'the question card takes the composer seat while waiting')
  assert.equal(await card.getByRole('heading', { name: '你的店在哪里、属于哪种类型？' }).count(), 1)
  assert.equal(await card.getByRole('radio').count(), 5)
  const submit = card.getByRole('button', { name: '提交答案' })
  assert.equal(await submit.isDisabled(), true, 'submit waits for an answer')
  const firstOption = card.locator('.question-option').filter({ hasText: '一二线社区咖啡店' })
  await firstOption.click()
  assert.equal(await firstOption.getAttribute('data-selected'), 'true')
  assert.equal(await submit.isEnabled(), true)
  await page.screenshot({ path: join(output, 'question-card.png') })
  await submit.click()

  await card.getByRole('heading', { name: '这次上新最想解决什么？' }).waitFor()
  assert.equal(await card.locator('.question-eyebrow').innerText(), '经营目标')
  const other = card.getByRole('textbox', { name: '其他答案' })
  await other.fill('晚上想多一些低因热饮')
  assert.equal(await submit.isEnabled(), true)
  await submit.click()
  await card.waitFor({ state: 'detached' })
  await page.getByText('收到，我继续调研。', { exact: true }).waitFor()

  const state = await page.evaluate(() => window.questionDockFixture)
  assert.deepEqual(state.sent, ['用饮品创新雷达帮我看看秋冬能上什么新品'])
  assert.equal(state.answers.length, 2)
  assert.deepEqual(state.answers[0].answers, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }])
  assert.deepEqual(state.answers[1].answers, [{ id: 'goal', selected: [], custom: '晚上想多一些低因热饮' }])
  assert.deepEqual(errors, [])
  console.log('Question dock UI passed: card replaces composer, select/other submit, sequential questions, custom answer, return to chat')
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}
