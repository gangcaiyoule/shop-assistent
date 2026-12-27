import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '..')
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg=='

async function fixture(t) {
  const profile = await mkdtemp(join(tmpdir(), 'shop-worker-chat-'))
  const key = '__shopChatWorker_' + randomUUID()
  const replies = [], calls = []
  let receive, execute = async () => {}
  const parentPort = { on(_name, callback) { receive = callback }, postMessage(reply) { replies.push(reply) } }
  globalThis[key] = {
    process: { ...process, argv: [process.execPath, 'worker', profile], parentPort },
    async runAgent(options) {
      calls.push(options)
      await execute(options)
      options.emit({ type: 'assistant_delta', text: '已核对。' })
      return options.sessionId ?? 'sdk-' + randomUUID()
    },
  }
  let source = ts.transpileModule(await readFile(join(root, 'desktop', 'worker.mts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  source = source.replace(/import\s+\{([^}]+)\}\s+from\s+(['"])([^'"]+)\2;?/g, (original, bindings, _quote, specifier) => {
    if (specifier === './agent.mjs') return `const {runAgent}=globalThis[${JSON.stringify(key)}];`
    return specifier.startsWith('.') ? `import { ${bindings} } from ${JSON.stringify(pathToFileURL(resolve(root, 'desktop-dist', specifier)).href)};` : original
  })
  await import('data:text/javascript;base64,' + Buffer.from(`const process=globalThis[${JSON.stringify(key)}].process;\n${source}`).toString('base64'))
  async function request(command) {
    const id = randomUUID()
    await receive({ data: { ...command, id } })
    const reply = replies.find((reply) => reply.id === id)
    assert.ok(reply, 'Every IPC request must settle')
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  t.after(async () => {
    await request({ action: 'shutdown' })
    delete globalThis[key]
    assert.ok(profile.startsWith(resolve(tmpdir()) + sep))
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  })
  await request({ action: 'history' })
  const add = async (input) => request({ action: 'attachment', command: { method: 'add', input } })
  const send = async (message, options) => {
    const runId = randomUUID()
    await request({ action: 'send', runId, message, options })
    return runId
  }
  return { profile, request, calls, replies, add, send, onExecute(callback) { execute = callback } }
}

test('accepted attachment snapshots outlive composer clearing, survive restart, and never import a chat Excel', async (t) => {
  const h = await fixture(t)
  const image = await h.add({ name: '参考.png', mimeType: 'image/png', data: png })
  const excel = await h.add({ name: '销售.xlsx', mimeType: mime, data: (await readFile(join(root, 'docs/fixtures/shop-sales-test.xlsx'))).toString('base64') })
  const runId = await h.send('分析附件', { attachmentIds: [image.id, excel.id], references: [], webEnabled: false })
  const accepted = h.replies.find((reply) => reply.runId === runId && reply.event?.type === 'message_accepted')
  assert.equal(accepted.event.attachments.length, 2)
  assert.equal(accepted.event.attachments[1].sheetCount, 2)
  assert.equal(accepted.event.attachments[1].preview, undefined)
  const first = (await h.request({ action: 'history' })).current
  assert.deepEqual(first.resources.attachmentIds, [image.id, excel.id])
  assert.equal(first.turns[0].attachments.length, 2)
  assert.equal(h.calls[0].availableAttachments.length, 2)
  await h.send('继续分析刚才的附件', { attachmentIds: [], references: [], webEnabled: false })
  const second = (await h.request({ action: 'history' })).current
  assert.equal(second.sessionId, first.sessionId)
  assert.equal(h.calls[1].sessionId, first.sessionId, 'No new attachment must not discard the SDK transcript')
  assert.equal(h.calls[1].attachments.length, 0, 'Do not resend image pixels on every follow-up')
  assert.equal(h.calls[1].availableAttachments.length, 2)
  assert.deepEqual(second.turns[1].attachments, [])
  assert.deepEqual((await h.request({ action: 'data', command: { method: 'listWorkbooks' } })).data, [])
  const saved = JSON.parse(await readFile(join(h.profile, 'chat-sessions', second.id + '.json'), 'utf8'))
  assert.deepEqual(saved.resources, second.resources)
  await h.request({ action: 'reset' })
  await h.send('新对话', { attachmentIds: [], references: [], webEnabled: false })
  assert.equal(h.calls.at(-1).availableAttachments.length, 0, 'A different conversation must not inherit accepted files')
})

test('two table references remain discoverable after submission, while a new message starts without a selection', async (t) => {
  const h = await fixture(t)
  const preview = (await h.request({ action: 'data', command: { method: 'pickWorkbook', filePath: join(root, 'docs/fixtures/shop-sales-test.xlsx') } })).data
  const imported = (await h.request({ action: 'data', command: { method: 'commitImport', input: { previewId: preview.previewId, sheets: preview.sheets.map(({ sheetId, headerRow }) => ({ sheetId, headerRow })) } } })).data
  const refs = ['A4:F7', 'A44:F44'].map((range) => ({ id: randomUUID(), kind: 'table', revision: imported.revision, context: { fileId: imported.fileId, sheetId: '1', range, revision: imported.revision } }))
  await h.send('我选了哪些数据', { references: refs, attachmentIds: [], webEnabled: false })
  const current = (await h.request({ action: 'history' })).current
  await h.send('把刚才的数据画图', { references: [], attachmentIds: [], webEnabled: false })
  assert.equal(h.calls.at(-1).sessionId, current.sessionId)
  assert.equal(h.calls.at(-1).references.length, 0)
  assert.equal(h.calls.at(-1).availableReferences.length, 2)
  assert.deepEqual(h.calls.at(-1).workbookIds, [imported.fileId])
  const acceptedBefore = h.replies.filter((reply) => reply.event?.type === 'message_accepted').length
  await assert.rejects(h.send('过期选区', { references: [{ ...refs[0], revision: 'b'.repeat(64) }] }), /数据已修改/)
  assert.equal(h.replies.filter((reply) => reply.event?.type === 'message_accepted').length, acceptedBefore)
  assert.equal((await h.request({ action: 'history' })).current.turns.length, 2)
})

test('output tools publish real files and chart data into the accepted message instead of a textual path', async (t) => {
  const h = await fixture(t)
  h.onExecute(async (options) => {
    const path = join(options.workspace, 'result.png')
    await writeFile(path, Buffer.from(png, 'base64'))
    const result = await options.extraTools.find((tool) => tool.name === 'show_image').handler({ path })
    assert.equal(result.isError, undefined)
  })
  await h.send('把结果图给我', { references: [], attachmentIds: [], webEnabled: false })
  const snapshot = await h.request({ action: 'history' })
  const artifact = snapshot.current.turns[0].artifacts[0]
  assert.equal(artifact.kind, 'image')
  assert.equal(artifact.scope.conversationId, snapshot.current.id)
  assert.equal((await h.request({ action: 'artifact', command: { method: 'list', filter: { conversationId: snapshot.current.id } } })).length, 1)
  const preview = await h.request({ action: 'artifact', command: { method: 'preview', id: artifact.id } })
  assert.match(preview.dataUrl, /^data:image\/png;base64,/)
  assert.equal(JSON.stringify(snapshot.current.turns[0]).includes('iVBOR'), false, 'Persist metadata instead of image base64 in message history')
})

test('a rejected first message leaves a new conversation and workspace selection available', async (t) => {
  const h = await fixture(t)
  await assert.rejects(h.send('失效数据', { workbookIds: [randomUUID()], references: [], attachmentIds: [] }), /工作簿已不可用/)
  const snapshot = await h.request({ action: 'history' })
  assert.equal(snapshot.current, undefined)
  assert.equal(snapshot.conversations.length, 0)
  assert.equal(h.calls.length, 0)
  assert.equal(h.replies.some((reply) => reply.event?.type === 'message_accepted'), false)
  await h.request({ action: 'selectWorkspace', workspaceId: 'default' })
  await h.send('修正后发送', { references: [], attachmentIds: [], webEnabled: false })
  assert.equal((await h.request({ action: 'history' })).current.turns.length, 1)
})

test('missing historical image and Excel files do not block an unrelated follow-up or leak into shell inputs', async (t) => {
  const h = await fixture(t)
  const image = await h.add({ name: '历史图.png', mimeType: 'image/png', data: png })
  const excel = await h.add({ name: '历史表.xlsx', mimeType: mime, data: (await readFile(join(root, 'docs/fixtures/shop-sales-test.xlsx'))).toString('base64') })
  await h.send('接收附件', { attachmentIds: [image.id, excel.id], references: [], webEnabled: false })
  await rm(join(h.profile, 'attachments', image.id, image.name))
  await rm(join(h.profile, 'attachments', excel.id, excel.name))
  await h.send('先聊一下经营策略', { attachmentIds: [], references: [], webEnabled: true })
  const followup = h.calls.at(-1)
  assert.equal(followup.availableAttachments.length, 0)
  assert.equal(followup.attachments.length, 0)
  assert.deepEqual(followup.workbookPaths, {})
  const count = h.calls.length
  await assert.rejects(h.send('重新发缺失附件', { attachmentIds: [image.id], references: [] }))
  assert.equal(h.calls.length, count)
})

test('idle history restores named legacy outputs once with a backup and no extra model execution', async (t) => {
  const h = await fixture(t)
  h.onExecute(async (options) => {
    const outputs = join(options.workspace, 'outputs', 'charts')
    await mkdir(outputs, { recursive: true })
    await writeFile(join(outputs, '趋势.png'), Buffer.from(png, 'base64'))
    await writeFile(join(outputs, '说明.txt'), '旧图片的说明。', 'utf8')
    options.emit({ type: 'assistant_delta', text: '文件在 `outputs/charts/`：`趋势.png`、`说明.txt`。' })
  })
  const runId = await h.send('恢复旧输出', { references: [], attachmentIds: [], webEnabled: false })
  const id = h.replies.find((reply) => reply.runId === runId && reply.event?.type === 'conversation_started').event.conversation.id
  const path = join(h.profile, 'chat-sessions', id + '.json')
  const original = await readFile(path, 'utf8')
  assert.equal(JSON.parse(original).turns[0].artifacts, undefined)
  const restored = await h.request({ action: 'history' })
  assert.deepEqual(restored.current.turns[0].artifacts.map((artifact) => artifact.kind), ['image', 'file'])
  assert.equal(await readFile(join(h.profile, 'chat-sessions', 'backups', id + '.before-artifact-recovery.json'), 'utf8'), original)
  const again = await h.request({ action: 'history' })
  assert.deepEqual(again.current.turns[0].artifacts, restored.current.turns[0].artifacts)
  assert.equal(h.calls.length, 1)
})

test('a failed optional output recovery keeps the original conversation readable and openable', async (t) => {
  const h = await fixture(t)
  h.onExecute(async (options) => {
    await mkdir(join(options.workspace, 'outputs'), { recursive: true })
    await writeFile(join(options.workspace, 'outputs', '趋势.png'), Buffer.from(png, 'base64'))
    options.emit({ type: 'assistant_delta', text: '旧图 `outputs/趋势.png`。' })
  })
  const runId = await h.send('保留旧对话', { references: [], attachmentIds: [], webEnabled: false })
  const id = h.replies.find((reply) => reply.runId === runId && reply.event?.type === 'conversation_started').event.conversation.id
  const path = join(h.profile, 'chat-sessions', id + '.json')
  const original = await readFile(path, 'utf8')
  const backups = join(h.profile, 'chat-sessions', 'backups')
  await mkdir(backups)
  await writeFile(join(backups, id + '.before-artifact-recovery.json'), '{"interrupted":')
  const current = (await h.request({ action: 'history' })).current
  assert.equal(current.id, id)
  assert.equal(current.turns[0].artifacts, undefined)
  assert.match(current.turns[0].answer, /旧图/)
  assert.equal((await h.request({ action: 'openConversation', conversationId: id })).current.id, id)
  assert.equal(await readFile(path, 'utf8'), original)
})


test('mid-run references are validated, delivered with metadata, and retained for follow-up turns', async (t) => {
  const h = await fixture(t)
  const preview = (await h.request({ action: 'data', command: { method: 'pickWorkbook', filePath: join(root, 'docs/fixtures/shop-sales-test.xlsx') } })).data
  const imported = (await h.request({ action: 'data', command: { method: 'commitImport', input: { previewId: preview.previewId, sheets: preview.sheets.map(({ sheetId, headerRow }) => ({ sheetId, headerRow })) } } })).data
  const reference = { id: randomUUID(), kind: 'table', revision: imported.revision, context: { fileId: imported.fileId, sheetId: imported.sheets[0].sheetId, range: 'A4:F7', revision: imported.revision } }
  let prepared
  h.onExecute(async ({ steering }) => {
    steering.prepareReferences = async (refs) => { prepared = refs; return JSON.stringify(refs) }
    const messageId = randomUUID()
    const runId = h.calls.at(-1).steering === steering ? h.replies.findLast((reply) => reply.event?.type === 'message_accepted').runId : undefined
    await assert.rejects(h.request({ action: 'steer', runId, messageId, message: '分析选区', references: [{ ...reference, revision: '0'.repeat(64) }] }), /已修改/)
    assert.equal(prepared, undefined)
    await h.request({ action: 'steer', runId, messageId, message: '分析选区', references: [reference] })
    assert.deepEqual(prepared, [reference])
    const stream = steering.stream({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'initial' } })
    await stream.next()
    assert.match((await stream.next()).value.message.content, /A4:F7/)
    steering.observe({ type: 'assistant', user_message_uuid: messageId })
    steering.close()
  })
  await h.send('先调研')
  const current = (await h.request({ action: 'history' })).current
  assert.deepEqual(current.resources.references, [reference])
  assert.deepEqual(current.turns[0].steering[0].references, [reference])
  assert.equal(current.turns[0].steering[0].status, 'received')
  h.onExecute(async () => {})
  await h.send('接着画图')
  assert.deepEqual(h.calls.at(-1).availableReferences, [reference])
})

test('an interactive question blocks the worker run until answerQuestion resolves it', { timeout: 10_000 }, async (t) => {
  const h = await fixture(t)
  const runId = randomUUID()
  let answers
  h.onExecute(async (options) => {
    assert.equal(typeof options.askUserQuestion, 'function')
    answers = await options.askUserQuestion({ questions: [{
      id: 'store-type', header: '店铺画像', question: '你的店属于哪种类型？',
      options: [{ label: '一二线社区咖啡店' }, { label: '县城或乡镇店' }],
    }] })
  })
  const sending = h.request({ action: 'send', runId, message: '先问我的店型', options: { webEnabled: false } })
  let card
  for (let attempt = 0; attempt < 100; attempt += 1) {
    card = h.replies.find((entry) => entry.runId === runId && entry.event?.type === 'user_question' && entry.event.card.state === 'waiting')?.event.card
    if (card) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(card, 'worker should publish the waiting question card')
  await h.request({ action: 'answerQuestion', input: { runId, cardId: card.id, answers: [{ id: 'store-type', selected: ['县城或乡镇店'] }] } })
  await sending
  assert.deepEqual(answers, [{ id: 'store-type', selected: ['县城或乡镇店'] }])
  assert.ok(h.replies.some((entry) => entry.runId === runId && entry.event?.type === 'user_question' && entry.event.card.state === 'answered'))
  await assert.rejects(h.calls.at(-1).askUserQuestion({ questions: [{ id: 'late', question: '还在吗？' }] }), /本轮任务已结束/)
})
