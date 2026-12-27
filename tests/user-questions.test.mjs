import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAskUserQuestionTool, UserQuestions } from '../desktop-dist/user-questions.mjs'

const question = {
  id: 'store-type',
  header: '店铺画像',
  description: '决定后面的客群和价格带。',
  question: '你的店属于哪种类型？',
  options: [
    { label: '一二线社区咖啡店', description: '熟客和日常复购为主' },
    { label: '写字楼 / 园区店', description: '通勤和午间高峰明显' },
    { label: '县城或乡镇店', description: '价格敏感度通常更高' },
  ],
}

function setup() {
  const events = []
  const controller = new AbortController()
  const questions = new UserQuestions(controller.signal, (event) => events.push(event))
  return { controller, questions, events }
}

test('ask emits one waiting card and resolves only after a valid answer', async () => {
  const { questions, events } = setup()
  const pending = questions.ask({ questions: [question] })
  const waiting = events.find((event) => event.type === 'user_question')
  assert.equal(waiting.card.state, 'waiting')
  assert.equal(waiting.card.questions[0].id, 'store-type')
  assert.equal(questions.waiting, true)

  questions.answer(waiting.card.id, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }])
  assert.deepEqual(await pending, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }])
  const settled = events.at(-1)
  assert.equal(settled.card.state, 'answered')
  assert.deepEqual(settled.card.answers, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }])
  assert.equal(questions.waiting, false)
})

test('empty selected without custom is a skip, while custom text answers a free-form question', async () => {
  const { questions, events } = setup()
  const skipped = questions.ask({ questions: [{ id: 'menu', question: '现在卖得最好的是什么？' }] })
  const waiting = events.find((event) => event.type === 'user_question')
  questions.answer(waiting.card.id, [{ id: 'menu', selected: [] }])
  assert.deepEqual(await skipped, [{ id: 'menu', selected: [] }])
  assert.equal(events.at(-1).card.state, 'skipped')

  const custom = questions.ask({ questions: [question] })
  const next = events.filter((event) => event.type === 'user_question').at(-1)
  questions.answer(next.card.id, [{ id: 'store-type', selected: [], custom: '  社区咖啡店  ' }])
  assert.deepEqual(await custom, [{ id: 'store-type', selected: [], custom: '社区咖啡店' }])
  assert.equal(events.at(-1).card.state, 'answered')
})

test('answer validation enforces single-choice, valid options and matching ids without consuming the wait', async () => {
  const { questions, events } = setup()
  const pending = questions.ask({ questions: [question] })
  const card = events.find((event) => event.type === 'user_question').card
  assert.throws(() => questions.answer(card.id, [{ id: 'store-type', selected: ['写字楼 / 园区店', '县城或乡镇店'] }]), /只能选择一项/)
  assert.throws(() => questions.answer(card.id, [{ id: 'store-type', selected: ['不存在的选项'] }]), /选项已失效/)
  assert.throws(() => questions.answer(card.id, [{ id: 'store-type', selected: ['县城或乡镇店'], custom: '自述' }]), /不能同时/)
  assert.equal(questions.waiting, true)
  questions.answer(card.id, [{ id: 'store-type', selected: ['县城或乡镇店'] }])
  assert.deepEqual(await pending, [{ id: 'store-type', selected: ['县城或乡镇店'] }])
})

test('multi-select accepts several options plus custom, and a new question can follow', async () => {
  const { questions, events } = setup()
  const multi = {
    id: 'equipment', question: '现在有哪些出品能力？', multi_select: true,
    options: [
      { label: '半自动咖啡机' }, { label: '制冰机' }, { label: '烤箱' },
    ],
  }
  const pending = questions.ask({ questions: [multi] })
  const card = events.find((event) => event.type === 'user_question').card
  questions.answer(card.id, [{ id: 'equipment', selected: ['半自动咖啡机', '烤箱'], custom: '还有一台磨豆机' }])
  assert.deepEqual(await pending, [{ id: 'equipment', selected: ['半自动咖啡机', '烤箱'], custom: '还有一台磨豆机' }])

  const next = questions.ask({ questions: [question] })
  assert.equal(events.filter((event) => event.type === 'user_question' && event.card.state === 'waiting').length, 2)
  const nextCard = events.filter((event) => event.type === 'user_question').at(-1).card
  questions.answer(nextCard.id, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }])
  await next
})

test('aborting a run cancels the pending card and rejects the waiting tool', async () => {
  const { controller, questions, events } = setup()
  const pending = questions.ask({ questions: [question] })
  const card = events.find((event) => event.type === 'user_question').card
  controller.abort(new Error('用户停止本轮任务'))
  await assert.rejects(pending, /已取消/)
  assert.equal(questions.waiting, false)
  assert.equal(events.at(-1).card.state, 'cancelled')
  assert.equal(events.at(-1).card.id, card.id)
  assert.throws(() => questions.answer(card.id, [{ id: 'store-type', selected: ['一二线社区咖啡店'] }]), /已经结束/)
})

test('the desktop MCP tool blocks while waiting and returns structured answers', async () => {
  const { questions, events } = setup()
  const tool = createAskUserQuestionTool((input) => questions.ask(input), (event) => events.push(event))
  const running = tool.handler({ questions: [question] })
  const card = events.find((event) => event.type === 'user_question').card
  assert.equal(events[0].type, 'tool_start')
  assert.equal(events[0].tool, 'ask_user_question')
  questions.answer(card.id, [{ id: 'store-type', selected: ['写字楼 / 园区店'] }])
  const result = await running
  assert.equal(result.isError, undefined)
  assert.deepEqual(JSON.parse(result.content[0].text), { answers: [{ id: 'store-type', selected: ['写字楼 / 园区店'] }] })
  assert.equal(events.at(-1).type, 'tool_result')
  assert.equal(events.at(-1).ok, true)
  assert.equal(events.at(-1).tool, 'ask_user_question')
})
