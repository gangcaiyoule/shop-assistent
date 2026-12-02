import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { conversationPolicy, conversationResources, replayImageIds } from '../desktop-dist/conversation-resources.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'

const fileId = randomUUID(), imageId = randomUUID()
const revision = 'a'.repeat(64)
const reference = { id: randomUUID(), kind: 'table', context: { fileId, sheetId: '1', range: 'A4:F7', revision } }
const image = { id: imageId, kind: 'image', name: '原图.png', mimeType: 'image/png', size: 100, status: 'ready', createdAt: new Date().toISOString() }
const turn = { question: '分析', answer: '结果', finished: true, tools: [], options: { references: [reference], attachmentIds: [imageId] }, attachments: [image] }
const conversation = { id: randomUUID(), workspaceId: 'default', title: '测试', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), turnCount: 1, turns: [turn] }

test('legacy turns become conversation resources and an empty composer does not withdraw accepted files', () => {
  const resources = conversationResources(conversation, { references: [], attachmentIds: [] })
  assert.deepEqual(resources.workbookIds, [fileId])
  assert.deepEqual(resources.attachmentIds, [imageId])
  assert.deepEqual(resources.references, [reference])
  assert.deepEqual(conversationResources({ ...conversation, resources }, { references: [], attachmentIds: [] }), resources)
  assert.equal(conversation.resources, undefined)
})

test('new references extend only this conversation and the same source is deduplicated', () => {
  const empty = { ...conversation, turns: [], turnCount: 0 }
  assert.deepEqual(conversationResources(empty), { workbookIds: [], attachmentIds: [], references: [] })
  const resources = conversationResources(conversation, { references: [{ ...reference, id: randomUUID() }] })
  assert.equal(resources.references.length, 1)
  assert.equal(resources.attachmentIds.length, 1)
})

test('legacy context-only turns preserve a stable discoverable reference without duplicating modern references', () => {
  const contextOnly = { ...conversation, turns: [{ ...turn, context: reference.context, options: undefined }] }
  const first = conversationResources(contextOnly)
  const second = conversationResources(contextOnly)
  assert.equal(first.references.length, 1)
  assert.deepEqual(first.references[0].context, reference.context)
  assert.equal(first.references[0].id, second.references[0].id)
  const modern = conversationResources({ ...conversation, turns: [{ ...turn, context: reference.context }] })
  assert.deepEqual(modern.references, [reference])
})

test('SDK policy follows accepted file versions and permissions; clearing the composer keeps the same policy', () => {
  const resources = conversationResources(conversation)
  const summary = [{ fileId, revision }]
  assert.equal(conversationPolicy(resources, summary, true), conversationPolicy({ ...resources, references: [] }, summary, true))
  assert.notEqual(conversationPolicy(resources, summary, true), conversationPolicy(resources, summary, false))
  assert.notEqual(conversationPolicy(resources, summary, true), conversationPolicy(resources, [{ fileId, revision: 'b'.repeat(64) }], true))
})

test('transcript fallback restores recent actual images within the SDK limits', () => {
  assert.deepEqual(replayImageIds(conversation, []), [imageId])
  assert.deepEqual(replayImageIds(conversation, [image]), [])
  assert.deepEqual(replayImageIds(conversation, [], 99), [])
  assert.deepEqual(replayImageIds(conversation, Array.from({ length: 12 }, (_, index) => ({ ...image, id: String(index) }))), [])
})

test('accepted metadata is not mistaken for tool output; published artifact and chart events are idempotent', () => {
  const target = { question: '', answer: '', finished: false, tools: [] }
  applyEvent(target, { type: 'message_accepted', attachments: [image] })
  assert.equal(target.tools.length, 0)
  const artifact = { id: randomUUID(), kind: 'image', name: '图.png', title: '趋势', mimeType: 'image/png', sizeBytes: 100, scope: { workspaceId: 'default', runId: randomUUID() }, createdAt: new Date().toISOString() }
  applyEvent(target, { type: 'artifact_ready', artifact })
  applyEvent(target, { type: 'artifact_ready', artifact })
  assert.equal(target.artifacts.length, 1)
  const chart = { chartId: randomUUID() }
  applyEvent(target, { type: 'chart_ready', chart })
  applyEvent(target, { type: 'chart_ready', chart })
  assert.equal(target.charts.length, 1)
})
