import test from 'node:test'
import assert from 'node:assert/strict'
import { helpText, parseCommand, resolveTask, taskListText } from '../desktop-dist/feishu/commands.mjs'

function task(overrides = {}) {
  const now = '2026-12-18T01:00:00.000Z'
  return {
    id: 'a1b2c3d4-0000-4000-8000-000000000000',
    title: '昨日销售日报',
    prompt: '分析昨天销售',
    workspaceId: 'workspace',
    schedule: { kind: 'daily', time: '09:00' },
    timezone: 'Asia/Shanghai',
    enabled: true,
    notifyOnFinish: true,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    nextRunAt: '2026-12-19T01:00:00.000Z',
    lastStatus: 'succeeded',
    ...overrides,
  }
}

test('recognizes the supported commands and leaves everything else to the agent', () => {
  assert.equal(parseCommand('帮助').kind, 'help')
  assert.equal(parseCommand('/help').kind, 'help')
  assert.equal(parseCommand('状态').kind, 'status')
  assert.equal(parseCommand('任务').kind, 'tasks')
  assert.equal(parseCommand('任务列表').kind, 'tasks')
  assert.deepEqual(parseCommand('运行 a1b2c3d4'), { kind: 'run', ref: 'a1b2c3d4' })
  assert.deepEqual(parseCommand('/run a1b2c3d4'), { kind: 'run', ref: 'a1b2c3d4' })
  assert.deepEqual(parseCommand('停止 a1b2c3d4'), { kind: 'stop', ref: 'a1b2c3d4' })
  assert.deepEqual(parseCommand('分析本周冰拿铁销量'), { kind: 'chat' })
  assert.deepEqual(parseCommand('帮我看看为什么销量下降'), { kind: 'chat' })
})

test('resolves tasks by id prefix or title', () => {
  const tasks = [task(), task({ id: 'b2c3d4e5-0000-4000-8000-000000000000', title: '竞品价格检查' })]
  assert.equal(resolveTask(tasks, 'a1b2c3d4').task?.title, '昨日销售日报')
  assert.equal(resolveTask(tasks, '竞品').task?.title, '竞品价格检查')
  assert.match(resolveTask(tasks, '不存在').error ?? '', /没有找到/)
  assert.match(resolveTask(tasks, '').error ?? '', /任务编号/)
})

test('reports ambiguous references instead of picking one', () => {
  const tasks = [task(), task({ id: 'a1b2c3d5-0000-4000-8000-000000000000', title: '另一个日报' })]
  assert.match(resolveTask(tasks, 'a1b2c3d').error ?? '', /多个任务/)
  assert.match(resolveTask(tasks, '日报').error ?? '', /多个任务/)
})

test('formats the task list with schedule, next run and last status', () => {
  const text = taskListText([task()], new Date('2026-12-18T03:00:00.000Z'))
  assert.match(text, /定时任务（1）/)
  assert.match(text, /昨日销售日报/)
  assert.match(text, /\[a1b2c3d4\]/)
  assert.match(text, /每天 09:00/)
  assert.match(text, /下次/)
  assert.match(text, /上次 已完成/)
})

test('explains how to use the bot', () => {
  const text = helpText()
  assert.match(text, /直接说需求/)
  assert.match(text, /运行/)
  assert.match(text, /停止/)
  assert.match(text, /桌面端/)
})
