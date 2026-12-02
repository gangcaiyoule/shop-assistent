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
