import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAttachmentStore, MAX_IMAGE_BYTES } from '../desktop-dist/attachment-store.mjs'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { agentTools, agentUserMessage } from '../desktop-dist/agent.mjs'
import { createSdkEventHandler } from '../desktop-dist/sdk-events.mjs'
import { createAvailableWorkbookStore } from '../desktop-dist/attachment-workbook.mjs'
import { createAttachmentTools } from '../desktop-dist/attachment-tools.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6f8AAAAASUVORK5CYII=', 'base64')
async function setup(t) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-attachments-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const workbooks = createWorkbookStore(profile)
  return { profile, workbooks, attachments: createAttachmentStore(profile, workbooks) }
}

test('image bytes persist across restart and are sent as vision blocks without exposing storage in records', async (t) => {
  const { profile, attachments } = await setup(t)
  const record = await attachments.add({ name: '../../图片.png', mimeType: 'image/png', data: png.toString('base64') })
  assert.equal(record.name, '图片.png')
  assert.equal(record.kind, 'image')
  assert.equal(record.status, 'ready')
  assert.equal(record.size, png.length)
  assert.equal('data' in record, false)
  assert.equal('path' in record, false)
  const reopened = createAttachmentStore(profile, createWorkbookStore(profile))
  assert.deepEqual(await reopened.get(record.id), record)
  assert.equal(await reopened.preview(record.id), 'data:image/png;base64,' + png.toString('base64'))
  const resolved = await reopened.resolve([record.id])
  const [input] = await Array.fromAsync(agentUserMessage('识别这张图片', resolved))
  assert.equal(input.message.content[1].type, 'image')
  assert.equal(input.message.content[1].source.media_type, 'image/png')
  assert.deepEqual(Buffer.from(input.message.content[1].source.data, 'base64'), png)
  await reopened.remove(record.id)
  await assert.rejects(reopened.resolve([record.id]), /找不到/)
  await assert.rejects(reopened.remove('../workbooks'), /记录无效/)
})

test('rejects spoofed content, unsupported spreadsheets, malformed base64 and oversized images before storing', async (t) => {
  const { attachments } = await setup(t)
  await assert.rejects(attachments.add({ name: 'fake.png', mimeType: 'image/png', data: Buffer.from('not an image').toString('base64') }), /文件内容/)
  await assert.rejects(attachments.add({ name: 'fake.jpg', mimeType: 'image/jpeg', data: png.toString('base64') }), /文件内容/)
  await assert.rejects(attachments.add({ name: 'wrong.png', mimeType: 'image/jpeg', data: png.toString('base64') }), /文件内容/)
  await assert.rejects(attachments.add({ name: 'vector.svg', mimeType: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') }), /文件内容/)
  await assert.rejects(attachments.add({ name: 'legacy.xls', mimeType: '', data: 'QUJDRA==' }), /另存为 .xlsx/)
  await assert.rejects(attachments.add({ name: 'fake.xlsx', mimeType: '', data: png.toString('base64') }), /有效的 .xlsx/)
  await assert.rejects(attachments.add({ name: 'bad.png', mimeType: '', data: 'a===AAAA' }), /编码无效/)
  await assert.rejects(attachments.add({ name: 'large.png', mimeType: '', data: Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64') }), /5 MB/)
})

test('Excel attachments are immediately readable, survive restart, expose their real path, and never publish an imported workbook', async (t) => {
  const { profile, workbooks, attachments } = await setup(t)
  const record = await attachments.addFile('docs/fixtures/shop-sales-test.xlsx')
  assert.equal(record.status, 'ready')
  assert.equal(record.sheetCount, 2)
  assert.equal(record.preview, undefined)
  assert.equal(record.workbook, undefined)
  assert.deepEqual(await workbooks.listWorkbooks(), [])
  const restartedWorkbooks = createWorkbookStore(profile)
  const restarted = createAttachmentStore(profile, restartedWorkbooks)
  const [resolved] = await restarted.resolve([record.id])
  assert.equal(resolved.workbook.summary.fileId, record.id)
  assert.equal(resolved.workbook.summary.sheets[0].headerRow, 3)
  const combined = createAvailableWorkbookStore(restartedWorkbooks, [resolved], [])
  const data = await combined.readSheetPage({ fileId: record.id, sheetId: resolved.workbook.summary.sheets[0].sheetId, offset: 0, limit: 40 })
  assert.ok(data.rows.length > 0)
  assert.deepEqual(await readFile(resolved.path), await readFile('docs/fixtures/shop-sales-test.xlsx'))
  const [discover] = createAttachmentTools([resolved], new AbortController().signal, () => {})
  const listed = JSON.parse((await discover.handler({})).content[0].text).attachments[0]
  assert.equal(listed.path, resolved.path)
  assert.equal(listed.fileId, record.id)
  assert.equal(listed.sheets[0].headerRow, 3)
  assert.deepEqual(await restartedWorkbooks.listWorkbooks(), [])
  await assert.rejects(combined.saveSheet({ fileId: record.id }), /仅供读取/)
  await restarted.remove(record.id)
  assert.deepEqual(await restartedWorkbooks.listWorkbooks(), [])
})

test('legacy pending Excel attachments migrate to ready without confirming or importing sheets', async (t) => {
  const { profile, workbooks, attachments } = await setup(t)
  const record = await attachments.addFile('docs/fixtures/shop-sales-test.xlsx')
  const path = join(profile, 'attachments', record.id, 'record.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  saved.status = 'needs_confirmation'
  saved.preview = { previewId: 'expired', fileName: saved.name, sizeBytes: saved.size, sheets: [] }
  await writeFile(path, JSON.stringify(saved))
  const restarted = createAttachmentStore(profile, workbooks)
  const ready = await restarted.get(record.id)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.sheetCount, 2)
  assert.equal(ready.preview, undefined)
  assert.equal((await restarted.available([record.id]))[0].workbook.summary.sheets.length, 2)
  assert.deepEqual(await workbooks.listWorkbooks(), [])
})

test('native picker reads are bounded and attachment batches enforce distinct IDs and image total size', async (t) => {
  const { profile, attachments } = await setup(t)
  const path = join(profile, 'oversized.png')
  await writeFile(path, Buffer.alloc(MAX_IMAGE_BYTES + 1))
  await assert.rejects(attachments.addFile(path), /大小限制/)
  const image = await attachments.add({ name: 'ok.png', mimeType: '', data: png.toString('base64') })
  await assert.rejects(attachments.resolve([image.id, image.id]), /不同的附件/)
  await assert.rejects(attachments.resolve(Array.from({ length: 13 }, () => crypto.randomUUID())), /最多/)
  const padded = Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES - png.length)])
  const records = []
  for (let i = 0; i < 5; i++) records.push(await attachments.add({ name: `${i}.png`, mimeType: 'image/png', data: padded.toString('base64') }))
  await assert.rejects(attachments.resolve(records.map((record) => record.id)), /合计不能超过 20 MB/)
  const old = await attachments.available([...records.map((record) => record.id), image.id])
  assert.ok(old.every((attachment) => attachment.image === undefined))
  const many = []
  for (let i = 0; i < 13; i++) many.push(await attachments.add({ name: `history${i}.png`, mimeType: 'image/png', data: png.toString('base64') }))
  assert.equal((await attachments.available(many.map((record) => record.id))).length, 13)
  const disk = JSON.parse(await readFile(join(profile, 'attachments', image.id, 'record.json'), 'utf8'))
  assert.equal(disk.data, undefined)
})

test('web tools use native SDK events, preserve links and failures, and defer detached web calls', () => {
  assert.ok(agentTools().includes('WebSearch'))
  assert.ok(agentTools().includes('WebFetch'))
  assert.ok(agentTools(false).includes('Bash'))
  assert.equal(agentTools(false).includes('WebSearch'), false)
  const events = []
  const receive = createSdkEventHandler((event) => events.push(event))
  receive({ type: 'assistant', uuid: 'a', message: { content: [{ type: 'tool_use', id: 'search', name: 'WebSearch', input: { query: 'local business news' } }] } })
  receive({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'search', content: 'still working' }] }, tool_use_result: { detachedToolCall: true } })
  assert.equal(events.filter((event) => event.type === 'tool_result').length, 0)
  const sources = { results: [{ title: 'News', url: 'https://example.com/news' }] }
  receive({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'search', content: 'done' }] }, tool_use_result: sources })
  assert.deepEqual(events.at(-1).result, sources)
  receive({ type: 'assistant', uuid: 'b', message: { content: [{ type: 'tool_use', id: 'fetch', name: 'WebFetch', input: { url: 'https://example.com/news' } }] } })
  receive({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'fetch', is_error: true, content: 'Safety preflight failed' }] } })
  assert.equal(events.at(-1).ok, false)
  assert.match(events.at(-1).result, /Safety preflight/)
})
