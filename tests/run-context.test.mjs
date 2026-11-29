import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inputSignature, prepareReferences, taskToolFailure, waitForWrite } from '../desktop-dist/run-context.mjs'
import { attachmentCommandSchema } from '../desktop-dist/attachment-contract.js'
import { chatSendOptionsSchema } from '../desktop-dist/context-contract.js'

const revision = 'a'.repeat(64)
const updated = 'b'.repeat(64)
const context = { fileId: 'first', sheetId: 'Sales', range: 'B4:D90', filters: [{ columnId: 'C', op: 'eq', value: '外卖' }], rowIds: [4, 15, 90], revision }
const ref = { id: 'selection', kind: 'table', context, revision }
const store = (version = revision) => ({ listWorkbooks: async () => [
  { fileId: 'first', revision: version, sheets: [{ sheetId: 'Sales' }] },
  { fileId: 'second', revision, sheets: [{ sheetId: 'Costs' }] },
] })

test('chat scope rejects stale workbooks; recurring tasks refresh the revision and preserve the scope', async () => {
  await assert.rejects(prepareReferences(store(updated), [ref]), /数据已修改/)
  const [fresh] = await prepareReferences(store(updated), [ref], undefined, true)
  assert.equal(fresh.revision, updated)
  assert.equal(fresh.context.revision, updated)
  assert.deepEqual(fresh.context.rowIds, [4, 15, 90])
  assert.deepEqual(fresh.context.filters, context.filters)
  assert.equal(ref.revision, revision, 'Do not mutate saved run snapshots')
})

test('multiple workbook references are validated together and chart sources cannot refer to missing workbooks', async () => {
  const other = { id: 'second', kind: 'table', context: { fileId: 'second', sheetId: 'Costs' } }
  const selected = await prepareReferences(store(), [ref, other], context)
  assert.equal(selected.length, 2, 'Do not duplicate the legacy context')
  assert.equal(selected[1].context.revision, revision)
  const separate = await prepareReferences(store(), [ref], { ...context, rowIds: [18, 20], filters: [{ columnId: 'C', op: 'eq', value: '堂食' }] })
  assert.equal(separate.length, 2, 'Same range with different filters or rows represents separate evidence')
  await assert.rejects(prepareReferences(store(), [{ id: 'chart', kind: 'chart', sources: [{ fileId: 'deleted', sheetId: 'Sales', range: 'A1:C2' }] }]), /不可用/)
})

test('SDK resumption depends on source scope, attachments and network permissions, not presentation labels', () => {
  const signature = inputSignature(undefined, { references: [ref], webEnabled: true, attachmentIds: ['image-1'] })
  assert.equal(signature, inputSignature(undefined, { references: [{ ...ref, id: 'renamed', label: '新标题' }], attachmentIds: ['image-1'] }))
  for (const options of [
    { references: [], attachmentIds: ['image-1'] },
    { references: [ref], webEnabled: false, attachmentIds: ['image-1'] },
    { references: [ref], attachmentIds: [] },
    { references: [{ ...ref, context: { ...context, rowIds: [4] } }], attachmentIds: ['image-1'] },
  ]) assert.notEqual(signature, inputSignature(undefined, options))
})

test('every failed tool produces a failed task result; recovered calls and text-only tasks remain valid', () => {
  assert.match(taskToolFailure({ tools: [{ ok: false }] }), /均失败/)
  assert.equal(taskToolFailure({ tools: [{ ok: false }, { ok: true }] }), undefined)
  assert.equal(taskToolFailure({ tools: [] }), undefined)
})

test('renderer IPC cannot supply native file paths or unbounded references', () => {
  assert.equal(attachmentCommandSchema.safeParse({ method: 'addFile', path: 'C:/private.txt' }).success, false)
  assert.equal(chatSendOptionsSchema.safeParse({ references: Array.from({ length: 33 }, () => ref) }).success, false)
  assert.equal(chatSendOptionsSchema.safeParse({ attachmentIds: ['../../secret'] }).success, false)
  assert.equal(chatSendOptionsSchema.safeParse({ references: [ref], attachmentIds: [] }).success, true)
})

test('a task waiting for a workbook write cancels promptly without interrupting that write', async () => {
  let finish
  const pending = new Promise((resolve) => { finish = resolve })
  const controller = new AbortController()
  const waiting = waitForWrite(pending, controller.signal)
  controller.abort(new Error('已取消'))
  await assert.rejects(waiting, /已取消/)
  finish()
  await waitForWrite(pending, new AbortController().signal)
})
