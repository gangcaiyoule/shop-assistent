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

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64')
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
  const block = input.message.content.find((block) => block.type === 'image')
  assert.equal(block.source.media_type, 'image/png')
  assert.deepEqual(Buffer.from(block.source.data, 'base64'), png)
  assert.match(input.message.content[1].text, new RegExp(record.id))
  assert.match(input.message.content[1].text, /图片.png/)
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

test('legacy Excel header choices are preserved in the private adapter without importing the attachment again', async (t) => {
  const { profile, workbooks, attachments } = await setup(t)
  const record = await attachments.addFile('docs/fixtures/shop-sales-test.xlsx')
  const original = (await attachments.available([record.id]))[0].workbook.summary
  const path = join(profile, 'attachments', record.id, 'record.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  saved.workbook = { ...original, fileId: crypto.randomUUID(), sheets: original.sheets.map((sheet) => sheet.sheetId === '1' ? { ...sheet, headerRow: 4, rowCount: sheet.rowCount - 1 } : sheet) }
  await writeFile(path, JSON.stringify(saved))
  const privateWorkbook = (await attachments.available([record.id]))[0].workbook
  const page = await privateWorkbook.store.readSheetPage({ fileId: record.id, sheetId: '1', offset: 0, limit: 2 })
  assert.equal(page.sheet.headerRow, 4)
  assert.equal(page.rows[0].excelRow, 5)
  const range = await privateWorkbook.store.readRange({ fileId: record.id, sheetId: '1', range: 'A5:F5' })
  assert.equal(range.sheet.headerRow, 4)
  assert.deepEqual(await workbooks.listWorkbooks(), [])
})

test('missing historical attachments do not block discovery while current resolve still rejects them', async (t) => {
  const { profile, attachments } = await setup(t)
  const image = await attachments.add({ name: '历史.png', mimeType: 'image/png', data: png.toString('base64') })
  const workbook = await attachments.addFile('docs/fixtures/shop-sales-test.xlsx')
  const surviving = await attachments.add({ name: '仍在.png', mimeType: 'image/png', data: png.toString('base64') })
  await rm(join(profile, 'attachments', image.id, image.name))
  await rm(join(profile, 'attachments', workbook.id, workbook.name))
  assert.deepEqual((await attachments.available([image.id, workbook.id, surviving.id, crypto.randomUUID()])).map((entry) => entry.record.id), [surviving.id])
  await assert.rejects(attachments.resolve([image.id]))
  await assert.rejects(attachments.resolve([workbook.id]))
  await assert.rejects(attachments.available(['../workbooks']))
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
