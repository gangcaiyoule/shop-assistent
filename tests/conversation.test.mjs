import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ConversationStore } from '../desktop-dist/conversation-store.mjs'

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), '店知 sessions-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const profile = join(folder, 'profile')
  const a = join(folder, '门店 A'), b = join(folder, '门店 B')
  await Promise.all([profile, a, b].map((path) => mkdir(path)))
  return { folder, profile, a, b, store: new ConversationStore(profile) }
}
const turn = (question) => ({ question, answer: '完成', tools: [], finished: true })

test('directories bind on first send; histories, SDK sessions and selected draft survive restart independently', async (t) => {
  const { store, a, b, profile } = await setup(t)
  assert.equal((await store.snapshot()).conversations.length, 0)
  const chosen = await store.addWorkspace(a)
  const workspaceA = chosen.draftWorkspaceId
  const again = await store.addWorkspace(a)
  assert.equal(again.workspaces.length, 2)
  const { conversation: first } = await store.begin('分析 A 店')
  first.turns.push(turn('分析 A 店')); first.sessionId = 'sdk-a'
  await store.save(first)
  await assert.rejects(store.selectWorkspace('default'), /不能更改/)
  await assert.rejects(store.addWorkspace(b), /不能更改/)
  await assert.rejects(store.save({ ...first, workspaceId: 'default' }), /不能更改/)
  await store.newConversation()
  const selectedB = await store.addWorkspace(b)
  const { conversation: second } = await store.begin('分析 B 店')
  second.turns.push(turn('分析 B 店')); second.sessionId = 'sdk-b'
  await store.save(second)
  assert.notEqual(first.id, second.id)
  assert.equal(second.workspaceId, selectedB.draftWorkspaceId)
  const reopened = new ConversationStore(profile)
  assert.equal((await reopened.snapshot()).current.sessionId, 'sdk-b')
  const old = await reopened.open(first.id)
  assert.equal(old.current.workspaceId, workspaceA)
  assert.equal(old.current.sessionId, 'sdk-a')
  assert.equal(old.current.turns[0].question, '分析 A 店')
  assert.equal(old.conversations.length, 2)
  await reopened.newConversation()
  assert.equal((await reopened.snapshot()).draftWorkspaceId, workspaceA)
  assert.equal((await new ConversationStore(profile).snapshot()).current, undefined)
})

test('missing custom workspace blocks execution without recreating it or rebinding the established session', async (t) => {
  const { store, a, profile } = await setup(t)
  await store.addWorkspace(a)
  const { conversation } = await store.begin('门店任务')
  conversation.turns.push(turn('门店任务')); await store.save(conversation)
  await rm(a, { recursive: true })
  const restart = new ConversationStore(profile)
  const state = await restart.snapshot()
  assert.equal(state.workspaces.find((item) => item.path === a).available, false)
  await assert.rejects(restart.begin('继续'), /恢复原路径/)
  await assert.rejects(readFile(a), { code: 'ENOENT' })
  assert.equal((await restart.snapshot()).current.workspaceId, conversation.workspaceId)
  await restart.newConversation()
  await restart.selectWorkspace('default')
  assert.equal((await restart.begin('新任务')).workspace.id, 'default')
})

test('legacy current and archived conversations migrate once, keep originals and settle interrupted tools', async (t) => {
  const { profile } = await setup(t)
  const old = { sessionId: 'legacy-sdk', turns: [{ ...turn('旧对话'), finished: false, tools: [{ call_id: 'one', tool: 'Bash', input: {} }] }] }
  const encoded = JSON.stringify(old)
  await writeFile(join(profile, 'conversation.json'), encoded)
  await mkdir(join(profile, 'conversations'))
  await writeFile(join(profile, 'conversations', randomUUID() + '.json'), JSON.stringify({ turns: [turn('归档对话')] }))
  const state = await new ConversationStore(profile).snapshot()
  assert.equal(state.conversations.length, 2)
  assert.equal(state.current.sessionId, 'legacy-sdk')
  assert.equal(state.current.workspaceId, 'default')
  assert.match(state.current.turns[0].error, /尚未完成/)
  assert.equal(state.current.turns[0].tools[0].ok, false)
  assert.equal(await readFile(join(profile, 'conversation.json'), 'utf8'), encoded)
  assert.equal((await new ConversationStore(profile).snapshot()).conversations.length, 2)
})

test('queued directory changes cannot race past the first message binding', async (t) => {
  const { store, b } = await setup(t)
  await store.snapshot()
  const begin = store.begin('先开始')
  const change = store.addWorkspace(b)
  const result = await Promise.allSettled([begin, change])
  assert.equal(result[0].status, 'fulfilled')
  assert.equal(result[1].status, 'rejected')
  assert.equal((await store.snapshot()).current.workspaceId, 'default')
})

test('output recovery is serialized, backs up exact original bytes, and preserves history ordering', async (t) => {
  const { store, profile } = await setup(t)
  const { conversation } = await store.begin('旧图表')
  conversation.turns.push(turn('旧图表')); conversation.sessionId = 'original-session'
  await store.save(conversation)
  const path = join(profile, 'chat-sessions', conversation.id + '.json')
  const original = await readFile(path, 'utf8')
  const index = await readFile(join(profile, 'chat-state.json'), 'utf8')
  const artifact = { id: randomUUID(), kind: 'image', title: '旧图', name: 'chart.png', mimeType: 'image/png', sizeBytes: 68,
    createdAt: new Date().toISOString(), scope: { workspaceId: 'default', conversationId: conversation.id, runId: randomUUID() } }
  await store.recoverArtifacts(async (current, workspace) => {
    assert.equal(workspace.id, current.workspaceId)
    current.turns[0].artifacts = [artifact]
    return true
  })
  const backup = join(profile, 'chat-sessions', 'backups', conversation.id + '.before-artifact-recovery.json')
  assert.equal(await readFile(backup, 'utf8'), original)
  const saved = await readFile(path, 'utf8')
  const recovered = JSON.parse(saved)
  assert.deepEqual(recovered.turns[0].artifacts, [artifact])
  assert.equal(recovered.updatedAt, conversation.updatedAt)
  assert.equal(recovered.sessionId, 'original-session')
  assert.equal(await readFile(join(profile, 'chat-state.json'), 'utf8'), index)
  await store.recoverArtifacts(async () => false)
  assert.equal(await readFile(path, 'utf8'), saved)
  await assert.rejects(store.recoverArtifacts(async (current) => { current.turns = []; throw new Error('interrupted') }), /interrupted/)
  assert.equal(await readFile(path, 'utf8'), saved)
  assert.equal(await readFile(backup, 'utf8'), original)
})

test('an incomplete or mismatched recovery backup never permits overwriting the original history', async (t) => {
  const { store, profile } = await setup(t)
  const { conversation } = await store.begin('备份中断')
  conversation.turns.push(turn('备份中断')); await store.save(conversation)
  const path = join(profile, 'chat-sessions', conversation.id + '.json')
  const original = await readFile(path, 'utf8')
  const backups = join(profile, 'chat-sessions', 'backups')
  await mkdir(backups)
  const backup = join(backups, conversation.id + '.before-artifact-recovery.json')
  const restore = async (current) => { current.turns[0].answer = 'recovered'; return true }
  await writeFile(backup, '{"id":')
  await assert.rejects(store.recoverArtifacts(restore))
  assert.equal(await readFile(path, 'utf8'), original)
  await writeFile(backup, JSON.stringify({ ...conversation, id: randomUUID() }))
  await assert.rejects(store.recoverArtifacts(restore), /不匹配/)
  assert.equal(await readFile(path, 'utf8'), original)
  await rm(backup)
  await store.recoverArtifacts(restore)
  assert.equal(await readFile(backup, 'utf8'), original)
})

test('invalid conversation IDs and corrupt indexes fail without replacing saved data', async (t) => {
  const { store, profile } = await setup(t)
  await store.snapshot()
  await assert.rejects(store.open('../../outside'), /找不到/)
  const encoded = '{broken'
  await writeFile(join(profile, 'chat-state.json'), encoded)
  await assert.rejects(new ConversationStore(profile).snapshot(), /无法读取/)
  assert.equal(await readFile(join(profile, 'chat-state.json'), 'utf8'), encoded)
})

async function create(store, question) {
  await store.newConversation()
  const { conversation } = await store.begin(question)
  conversation.turns.push(turn(question))
  await store.save(conversation)
  return conversation
}

test('manual order upgrades from the previous recent-first view and old activity no longer moves rows', async (t) => {
  const { store, profile } = await setup(t)
  const a = await create(store, '会话 A')
  const b = await create(store, '会话 B')
  const c = await create(store, '会话 C')
  const indexFile = join(profile, 'chat-state.json')
  const index = JSON.parse(await readFile(indexFile, 'utf8'))
  const times = new Map([[a.id, '2026-01-01T00:00:00.000Z'], [b.id, '2026-01-03T00:00:00.000Z'], [c.id, '2026-01-02T00:00:00.000Z']])
  for (const summary of index.conversations) {
    summary.updatedAt = times.get(summary.id)
    delete summary.titleSource
    delete summary.hasPausedTask
    const path = join(profile, 'chat-sessions', summary.id + '.json')
    const conversation = JSON.parse(await readFile(path, 'utf8'))
    conversation.updatedAt = summary.updatedAt
    await writeFile(path, JSON.stringify(conversation))
  }
  delete index.conversationOrder
  await writeFile(indexFile, JSON.stringify(index))

  const reopened = new ConversationStore(profile)
  const migrated = await reopened.snapshot()
  assert.deepEqual(migrated.conversations.map((item) => item.title), ['会话 B', '会话 C', '会话 A'])
  assert.deepEqual(migrated.conversations.map((item) => item.titleSource), ['auto', 'auto', 'auto'])
  const persisted = JSON.parse(await readFile(indexFile, 'utf8'))
  assert.deepEqual(persisted.conversationOrder.default, [b.id, c.id, a.id])

  const current = migrated.current
  current.turns.push(turn('再聊一句'))
  await reopened.save(current)
  const afterActivity = await reopened.snapshot()
  assert.deepEqual(afterActivity.conversations.map((item) => item.id), [b.id, c.id, a.id])
  const d = await create(reopened, '新会话 D')
  assert.deepEqual((await reopened.snapshot()).conversations.map((item) => item.id), [d.id, b.id, c.id, a.id])
})

test('rename normalizes the title, keeps timestamps and order, and user titles survive stale saves and restarts', async (t) => {
  const { store, profile } = await setup(t)
  const first = await create(store, '原会话')
  const second = await create(store, '第二段')
  const before = await store.open(first.id)
  const original = before.conversations.find((item) => item.id === first.id)
  const stale = before.current
  assert.equal(stale.id, first.id)
  assert.ok(second)
  assert.equal(await store.rename(first.id, '  门店   \n  调研　'), '门店 调研')
  const renamed = await store.snapshot()
  const summary = renamed.conversations.find((item) => item.id === first.id)
  assert.equal(summary.title, '门店 调研')
  assert.equal(summary.titleSource, 'user')
  assert.equal(summary.updatedAt, original.updatedAt)
  assert.deepEqual(renamed.conversations.map((item) => item.id), before.conversations.map((item) => item.id))
  assert.equal((await new ConversationStore(profile).snapshot()).conversations.find((item) => item.id === first.id).title, '门店 调研')

  stale.title = '旧内存里的标题'
  stale.turns.push(turn('继续原会话'))
  await store.save(stale)
  const afterSave = await store.snapshot()
  assert.equal(afterSave.conversations.find((item) => item.id === first.id).title, '门店 调研')
  assert.equal(afterSave.current.title, '门店 调研')

  await assert.rejects(store.rename(first.id, '  \n  '), /不能为空/)
  await assert.rejects(store.rename(first.id, '字'.repeat(61)), /不能超过 60/)
  await assert.rejects(store.rename('not-a-conversation', '名称'), /找不到/)
})

test('paused task metadata follows saved task state for deletion warnings', async (t) => {
  const { store } = await setup(t)
  await store.newConversation()
  const { conversation } = await store.begin('暂停的任务')
  const paused = turn('暂停的任务')
  paused.finished = false
  paused.task = { id: randomUUID(), state: 'paused' }
  paused.runId = randomUUID()
  conversation.turns.push(paused)
  await store.save(conversation)
  assert.equal((await store.snapshot()).conversations[0].hasPausedTask, true)
  paused.task = { id: paused.task.id, state: 'succeeded' }
  await store.save(conversation)
  assert.equal((await store.snapshot()).conversations[0].hasPausedTask, false)
})

test('delete keeps the current selection for background rows and picks the next same-folder row when the current one is removed', async (t) => {
  const { store, profile, a } = await setup(t)
  const first = await create(store, '第一条')
  const second = await create(store, '第二条')
  const third = await create(store, '第三条')
  await store.reorder('default', [first.id, second.id, third.id])
  await store.open(second.id)
  const backup = join(profile, 'chat-sessions', 'backups', third.id + '.before-artifact-recovery.json')
  await mkdir(join(profile, 'chat-sessions', 'backups'), { recursive: true })
  await writeFile(backup, 'previous bytes')
  const workspaceFile = join(a, 'keep.txt')
  await writeFile(workspaceFile, 'original')

  let state = await store.snapshot()
  await store.delete(first.id)
  state = await store.snapshot()
  assert.equal(state.current.id, second.id)
  assert.deepEqual(state.conversations.map((item) => item.id), [second.id, third.id])
  await assert.rejects(readFile(join(profile, 'chat-sessions', first.id + '.json')), { code: 'ENOENT' })

  await store.delete(third.id)
  assert.equal(await readFile(backup, { encoding: 'utf8' }).catch(() => 'missing'), 'missing')
  state = await store.snapshot()
  assert.equal(state.current.id, second.id)
  await store.delete(second.id)
  state = await store.snapshot()
  assert.equal(state.current, undefined)
  assert.equal(state.draftWorkspaceId, 'default')
  assert.deepEqual(state.conversations, [])
  assert.equal(await readFile(workspaceFile, 'utf8'), 'original')
  await assert.rejects(store.delete(second.id), /找不到/)
  assert.equal((await new ConversationStore(profile).snapshot()).conversations.length, 0)
})

test('deleting the current last row chooses the previous row in the same folder', async (t) => {
  const { store } = await setup(t)
  const first = await create(store, '留在前面')
  const last = await create(store, '删除最后一条')
  await store.reorder('default', [first.id, last.id])
  await store.open(last.id)
  await store.delete(last.id)
  assert.equal((await store.snapshot()).current.id, first.id)
})

test('reorder only accepts the exact same-folder membership and persists without bumping activity times', async (t) => {
  const { store, profile, a } = await setup(t)
  const first = await create(store, '默认一')
  const second = await create(store, '默认二')
  const third = await create(store, '默认三')
  await store.newConversation()
  const chosen = await store.addWorkspace(a)
  const other = await create(store, '其他目录')
  const before = await store.snapshot()
  await store.reorder('default', [first.id, third.id, second.id])
  const reordered = await store.snapshot()
  assert.deepEqual(reordered.conversations.filter((item) => item.workspaceId === 'default').map((item) => item.id), [first.id, third.id, second.id])
  assert.deepEqual(reordered.conversations.find((item) => item.id === first.id), before.conversations.find((item) => item.id === first.id))
  assert.equal((await new ConversationStore(profile).snapshot()).conversations.find((item) => item.workspaceId === chosen.draftWorkspaceId).id, other.id)
  await assert.rejects(store.reorder('default', [first.id, second.id]), /会话列表已变化/)
  await assert.rejects(store.reorder('default', [first.id, second.id, second.id]), /会话列表已变化/)
  await assert.rejects(store.reorder('default', [first.id, second.id, other.id]), /会话列表已变化/)
  await assert.rejects(store.reorder('missing', []), /找不到/)
  assert.deepEqual((await store.snapshot()).conversations.filter((item) => item.workspaceId === 'default').map((item) => item.id), [first.id, third.id, second.id])
})
