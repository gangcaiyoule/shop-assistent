import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import ts from 'typescript'

// Exercise the real worker adapter with a real TaskService and controlled I/O/SDK
// boundaries. Sources are transpiled in memory; no Electron window, credentials,
// model requests, or production profile is needed.
const root = process.env.SHOP_TASK_WORKER_TEST_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..')
const oldRevision = 'a'.repeat(64), newRevision = 'b'.repeat(64)
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done }); return { promise, resolve } }
async function flushMicrotasks() { for (let count = 0; count < 100; count += 1) await Promise.resolve() }

async function fixture(t, { blockTaskValidation = false, notificationError, agentGate, chatMessage } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-worker-tasks-'))
  const profile = join(directory, 'profile'), workspace = join(profile, 'workspace')
  await mkdir(workspace, { recursive: true })
  const validation = deferred(), releaseValidation = deferred(), saveStarted = deferred(), releaseSave = deferred()
  const chatStarted = deferred(), releaseChat = deferred()
  const globalKey = `__shopWorkerTest_${randomUUID()}`
  const replies = [], waiters = new Set(), agentCalls = [], notifications = [], conversationWrites = []
  let receive, snapshotCount = 0, saving = false, saveCalls = 0, revision = oldRevision
  const existingConversation = {
    id: randomUUID(), workspaceId: 'default', title: '原有聊天', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), turnCount: 1,
    sessionId: 'existing-chat-sdk-session', turns: [{ question: '之前的问题', answer: '之前的回答', tools: [], finished: true }],
  }
  let current = structuredClone(existingConversation)
  const workbook = () => ({ fileId: 'book-1', fileName: 'saved.xlsx', revision, sheets: [{ sheetId: 'Sheet1', name: 'Sheet1', headerRow: 1 }] })
  const store = {
    async listWorkbooks() { return [workbook()] },
    async saveSheet() {
      saveCalls += 1; saving = true; saveStarted.resolve()
      await releaseSave.promise
      revision = newRevision; saving = false
      return workbook()
    },
  }
  class Conversations {
    async snapshot() {
      snapshotCount += 1
      // Two earlier reads initialize and validate the automatic built-in inventory alert before the task runs.
      if (blockTaskValidation && snapshotCount === 5) { validation.resolve(); await releaseValidation.promise }
      return structuredClone({ workspaces: [{ id: 'default', name: '默认目录', path: workspace, available: true, isDefault: true }], conversations: [], draftWorkspaceId: 'default', current })
    }
    async begin(message) {
      return { conversation: structuredClone(current), workspace: { id: 'default', path: workspace, available: true } }
    }
    async save(value) { current = structuredClone(value); conversationWrites.push(structuredClone(value)) }
    async recoverArtifacts() { /* This task-I/O fixture has no legacy generated files. */ }
  }
  class WorkbookError extends Error { constructor(code, message) { super(message); this.code = code } }
  const realTaskModule = await import(pathToFileURL(join(root, 'desktop-dist', 'task-service.mjs')).href)
  const overrides = {
    'node:fs/promises': { async mkdir() {} },
    './agent.mjs': { async runAgent(options) {
      agentCalls.push({ ...options, savingAtStart: saving })
      options.controller.signal.throwIfAborted()
      if (options.message === chatMessage) {
        chatStarted.resolve()
        await releaseChat.promise
      }
      if (agentGate) {
        options.emit({ type: 'assistant_delta', text: '正在搜索原料行情。' })
        options.emit({ type: 'tool_start', call_id: 'search', tool: 'WebSearch', input: { query: '咖啡豆价格' } })
        await agentGate
        options.emit({ type: 'tool_result', call_id: 'search', tool: 'WebSearch', input: {}, result: '公开报价', ok: true })
      }
      options.emit({ type: 'assistant_delta', text: '检查完成。' })
      return `task-sdk-${agentCalls.length}`
    } },
    './attachment-store.mjs': { createAttachmentStore() { return { async resolve() { return [] }, async available() { return [] } } } },
    './conversation-store.mjs': { ConversationStore: Conversations, async requireWorkspace() {} },
    './data/workbook-store.mjs': { createWorkbookStore() { return store }, WorkbookError },
    './task-service.mjs': { ...realTaskModule, createTaskService(profile, options) { return realTaskModule.createTaskService(profile, { ...options, abortGraceMs: 100 }) } },
  }
  const fakeParent = {
    on(_event, callback) { receive = callback },
    postMessage(reply) {
      replies.push(reply)
      for (const waiter of [...waiters]) waiter(reply)
      if ('notification' in reply) {
        notifications.push(reply)
        queueMicrotask(() => { void receive({ data: { action: 'notificationResult', id: reply.notificationId, error: notificationError } }) })
      }
    },
  }
  globalThis[globalKey] = { overrides, process: { ...process, argv: [process.execPath, 'worker', profile], parentPort: fakeParent } }
  const source = await readFile(join(root, 'desktop', 'worker.mts'), 'utf8')
  let compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  compiled = compiled.replace(/import\s+\{([^}]+)\}\s+from\s+(['"])([^'"]+)\2;?/g, (original, bindings, _quote, specifier) => {
    if (overrides[specifier]) return `const { ${bindings} } = globalThis[${JSON.stringify(globalKey)}].overrides[${JSON.stringify(specifier)}];`
    if (specifier.startsWith('.')) return `import { ${bindings} } from ${JSON.stringify(pathToFileURL(resolve(root, 'desktop-dist', specifier)).href)};`
    return original
  })
  compiled = `const process = globalThis[${JSON.stringify(globalKey)}].process;\n${compiled}`

  function waitFor(predicate, timeout = 3000) {
    const found = replies.find(predicate)
    if (found) return Promise.resolve(found)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(listener); reject(new Error('Worker event timed out')) }, timeout)
      const listener = (reply) => { if (predicate(reply)) { clearTimeout(timer); waiters.delete(listener); resolve(reply) } }
      waiters.add(listener)
    })
  }
  async function request(command) {
    const id = randomUUID()
    await receive({ data: { ...command, id } })
    const reply = replies.find((item) => item.id === id)
    assert.ok(reply, 'Worker must reply to every request')
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  async function shutdown() { await request({ action: 'shutdown' }) }
  t.after(async () => {
    releaseValidation.resolve(); releaseSave.resolve(); releaseChat.resolve()
    if (receive) await shutdown()
    delete globalThis[globalKey]
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error('Invalid temporary profile path')
    await rm(directory, { recursive: true, force: true })
  })
  await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
  const task = (command) => request({ action: 'task', command })
  await task({ method: 'list' })
  const taskInput = {
    title: '工作目录检查', prompt: '读取已保存数据并检查更新。', workspaceId: 'default', schedule: { kind: 'interval', minutes: 5 },
    timezone: 'Asia/Shanghai', enabled: true, notifyOnFinish: false,
    references: [{ id: 'table-1', kind: 'table', revision: oldRevision, context: { fileId: 'book-1', sheetId: 'Sheet1', range: 'A2:B9', revision: oldRevision } }],
  }
  return {
    profile, workspace, taskInput, agentCalls, notifications, conversationWrites, existingConversation,
    task, request, shutdown, validation: validation.promise, saveStarted: saveStarted.promise,
    releaseValidation: releaseValidation.resolve, releaseSave: releaseSave.resolve,
    chatStarted: chatStarted.promise, releaseChat: releaseChat.resolve,
    get saveCalls() { return saveCalls },
    beginSave: () => request({ action: 'data', command: { method: 'saveSheet', input: {} } }),
    async waitRun(id, predicate = (run) => !['queued', 'running'].includes(run.status)) {
      return (await waitFor((reply) => reply.taskEvent?.type === 'run' && reply.taskEvent.run.id === id && predicate(reply.taskEvent.run))).taskEvent.run
    },
  }
}

test('a scheduled agent task can finish while an ordinary chat is still running', { timeout: 10_000 }, async (t) => {
  const message = '正在进行的对话'
  const h = await fixture(t, { chatMessage: message })
  const task = await h.task({ method: 'save', input: h.taskInput })
  const runId = randomUUID()
  const chat = h.request({ action: 'send', runId, message, options: { webEnabled: false } })
  try {
    await Promise.race([h.chatStarted, chat])
    const run = await h.task({ method: 'runNow', id: task.id })
    assert.equal((await h.waitRun(run.id)).status, 'succeeded')
    const snapshot = await h.request({ action: 'history' })
    assert.ok(snapshot.activeRuns.some((entry) => entry.runId === runId))
  } finally {
    h.releaseChat()
    await chat
  }
})

test('task reserves a reader after validation, waits for an existing save, then reads its new revision in an isolated SDK run', { timeout: 10_000 }, async (t) => {
  const h = await fixture(t, { blockTaskValidation: true })
  const task = await h.task({ method: 'save', input: h.taskInput })
  const run = await h.task({ method: 'runNow', id: task.id })
  await h.validation
  const saving = h.beginSave(); await h.saveStarted
  h.releaseValidation(); await flushMicrotasks()
  assert.equal(h.agentCalls.length, 0, 'Do not start an Agent while an earlier sheet save is in flight')
  const secondSave = await h.beginSave()
  assert.equal(secondSave.ok, false, 'A task reader reservation rejects another save')
  assert.equal(h.saveCalls, 1)
  h.releaseSave(); assert.equal((await saving).ok, true)
  assert.equal((await h.waitRun(run.id)).status, 'succeeded')
  const call = h.agentCalls[0]
  assert.equal(call.savingAtStart, false)
  assert.equal(call.references[0].revision, newRevision)
  assert.equal(call.references[0].context.revision, newRevision)
  assert.equal(call.workspace, join(h.workspace, '.shop-assistant', 'tasks', task.id, run.id))
  assert.equal(call.configDir, join(h.profile, 'task-agent-profiles', run.id))
  assert.deepEqual(call.previous, [])
  assert.equal(call.sessionId, undefined)
  assert.deepEqual(h.conversationWrites, [])
  assert.deepEqual((await h.request({ action: 'history' })).current, h.existingConversation)
})

test('shutdown waits for an in-flight sheet save before acknowledging process termination', { timeout: 10_000 }, async (t) => {
  const h = await fixture(t)
  const saving = h.beginSave(); await h.saveStarted
  let acknowledged = false
  const closing = h.shutdown().then(() => { acknowledged = true })
  await flushMicrotasks()
  assert.equal(acknowledged, false, 'Main must not kill the worker before its accepted save has finished')
  h.releaseSave()
  await Promise.all([saving, closing])
  assert.equal(acknowledged, true)
})

test('cancelling a task waiting for a sheet save does not exhaust the abort grace or halt the scheduler', { timeout: 10_000 }, async (t) => {
  const h = await fixture(t, { blockTaskValidation: true })
  const task = await h.task({ method: 'save', input: h.taskInput })
  const run = await h.task({ method: 'runNow', id: task.id })
  await h.validation
  const saving = h.beginSave(); await h.saveStarted
  h.releaseValidation(); await flushMicrotasks()
  await h.task({ method: 'cancel', runId: run.id })
  assert.equal((await h.waitRun(run.id)).status, 'cancelled', 'Waiting for a write must remain abortable before any SDK process starts')
  assert.equal(h.agentCalls.length, 0)
  h.releaseSave(); await saving
  const retry = await h.task({ method: 'runNow', id: task.id })
  assert.equal((await h.waitRun(retry.id)).status, 'succeeded', 'Cancellation must leave scheduling usable')
})

test('worker records desktop notification acknowledgement and failure without changing the execution result', { timeout: 10_000 }, async (t) => {
  for (const notificationError of [undefined, '系统不支持桌面通知']) {
    await t.test(notificationError ? 'failed acknowledgement' : 'successful acknowledgement', async (t) => {
      const h = await fixture(t, { notificationError })
      const task = await h.task({ method: 'save', input: { ...h.taskInput, notifyOnFinish: true } })
      const run = await h.task({ method: 'runNow', id: task.id })
      const result = await h.waitRun(run.id, (value) => value.notificationSent !== undefined)
      assert.equal(result.status, 'succeeded')
      assert.equal(result.notificationSent, !notificationError)
      assert.equal(result.notificationError, notificationError)
      assert.equal(h.notifications.length, 1)
      assert.equal(h.notifications[0].notification.runId, run.id)
      assert.equal(h.notifications[0].notification.taskId, task.id)
    })
  }
})


test('worker forwards real-time task events and keeps unreferenced market research out of local files', async (t) => {
  const gate = deferred()
  t.after(() => gate.resolve())
  const h = await fixture(t, { agentGate: gate.promise })
  const task = await h.task({ method: 'save', input: { ...h.taskInput, title: '调研原料价格', prompt: '去调研一下我们咖啡店原料价格是否有变化，有什么应对策略', references: [] } })
  const run = await h.task({ method: 'runNow', id: task.id })
  const progress = await h.waitRun(run.id, (run) => run.status === 'running' && run.tools.length > 0)
  assert.match(progress.output, /正在搜索/)
  assert.equal(progress.tools[0].result, undefined)
  assert.deepEqual(progress.parts.map((part) => part.type), ['text', 'tool'])
  assert.equal(h.agentCalls[0].researchOnly, true)
  assert.equal(h.agentCalls[0].askUserQuestion, undefined, 'unattended scheduled tasks cannot wait for a question card')
  assert.ok(!h.agentCalls[0].message.includes(h.workspace))
  assert.deepEqual(h.agentCalls[0].workbookIds, [])
  assert.match((await h.task({ method: 'runs' }))[0].output, /正在搜索/)
  gate.resolve()
  const final = await h.waitRun(run.id)
  assert.equal(final.status, 'succeeded')
  assert.deepEqual(final.parts.map((part) => part.type), ['text', 'tool', 'text'])
  assert.equal(final.tools[0].ok, true)
})
