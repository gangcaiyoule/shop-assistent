import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateFeishuMessage } from '../desktop-dist/feishu/evaluator.mjs'

test('ignores casual group messages', () => {
  assert.equal(evaluateFeishuMessage('好的', 'group').action, 'ignore')
  assert.equal(evaluateFeishuMessage('最近天气不错', 'group').action, 'ignore')
})

test('creates high-confidence tickets for group business questions', () => {
  const result = evaluateFeishuMessage('这个季度的销售额怎么样？', 'group')
  assert.equal(result.action, 'create')
  assert.equal(result.category, 'sales')
})

test('asks for confirmation before external or mutating actions', () => {
  assert.equal(evaluateFeishuMessage('把销售数据发给投资人', 'group').action, 'ask')
})

test('keeps direct messages on the existing chat path', () => {
  assert.equal(evaluateFeishuMessage('你好', 'p2p').action, 'create')
})
