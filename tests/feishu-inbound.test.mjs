import test from 'node:test'
import assert from 'node:assert/strict'
import { parseInbound } from '../desktop-dist/feishu/inbound.mjs'

const at = () => new Date('2026-12-18T03:00:00.000Z')

function event(overrides = {}) {
  return {
    message: {
      message_id: 'om_missing',
      chat_id: 'oc_chat',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '你好' }),
      ...overrides.message,
    },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' }, ...overrides.sender },
  }
}

test('parses a p2p text message', () => {
  assert.deepEqual(parseInbound(event(), at), {
    messageId: 'om_missing', chatId: 'oc_chat', chatType: 'p2p', openId: 'ou_user',
    text: '你好', at: '2026-12-18T03:00:00.000Z',
  })
})

test('ignores messages sent by apps and bots', () => {
  assert.equal(parseInbound(event({ sender: { sender_type: 'app' } }), at), undefined)
})

test('ignores malformed and unsupported messages', () => {
  assert.equal(parseInbound({}, at), undefined)
  assert.equal(parseInbound(event({ message: { message_type: 'image' } }), at), undefined)
  assert.equal(parseInbound(event({ message: { content: 'not json' } }), at), undefined)
  assert.equal(parseInbound(event({ message: { content: JSON.stringify({ text: '   ' }) } }), at), undefined)
})

test('strips @ placeholders from the text and preserves the mentioned open IDs', () => {
  const value = event({
    message: {
      chat_type: 'group',
      content: JSON.stringify({ text: '@_user_1 本周销量怎么样' }),
      mentions: [{ key: '@_user_1', name: '店知', id: { open_id: 'ou_bot' } }],
    },
  })
  assert.equal(parseInbound(value, at)?.text, '本周销量怎么样')
  assert.deepEqual(parseInbound(value, at)?.mentionedOpenIds, ['ou_bot'])
})

test('preserves the presence of mentions when Feishu provides no open ID', () => {
  const value = event({ message: {
    chat_type: 'group',
    content: JSON.stringify({ text: '@_all 本周销量怎么样' }),
    mentions: [{ key: '@_all', name: '所有人' }],
  } })
  assert.deepEqual(parseInbound(value, at)?.mentionedOpenIds, [])
})

test('flattens rich-text posts', () => {
  const value = event({
    message: {
      message_type: 'post',
      content: JSON.stringify({
        title: '经营日报',
        content: [[{ tag: 'text', text: '今天卖了 ' }, { tag: 'text', text: '10 杯' }], [{ tag: 'at', user_id: 'ou_bot' }]],
      }),
    },
  })
  assert.equal(parseInbound(value, at)?.text, '经营日报\n今天卖了 10 杯')
})


test('preserves Feishu thread relationships for topic routing', () => {
  const value = event({
    message: { thread_id: 'omt_thread', root_id: 'om_root', parent_id: 'om_parent' },
  })
  assert.deepEqual(parseInbound(value, at), {
    messageId: 'om_missing', chatId: 'oc_chat', chatType: 'p2p', openId: 'ou_user', text: '你好',
    threadId: 'omt_thread', rootMessageId: 'om_root', parentMessageId: 'om_parent', at: '2026-12-18T03:00:00.000Z',
  })
})
