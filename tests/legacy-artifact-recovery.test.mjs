import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { legacyArtifactRunId, recoverLegacyArtifacts } from '../desktop-dist/legacy-artifact-recovery.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64')
async function fixture(t, answer) {
  const folder = await mkdtemp(join(tmpdir(), 'shop-legacy-artifacts-')), workspacePath = join(folder, 'workspace'), outputs = join(workspacePath, 'outputs', 'charts'), profile = join(folder, 'profile')
  await Promise.all([mkdir(outputs, { recursive: true }), mkdir(profile)])
  t.after(async () => { if (!resolve(folder).startsWith(resolve(tmpdir()) + sep)) throw new Error('Invalid cleanup path'); await rm(folder, { recursive: true, force: true }) })
  const workspace = { id: 'default', name: '默认目录', path: workspacePath, isDefault: true, available: true }
  const now = new Date().toISOString()
  const conversation = { id: randomUUID(), workspaceId: workspace.id, title: '历史会话', createdAt: now, updatedAt: now, turnCount: 1, turns: [{ question: '分析经营数据并导出图片与表格。', answer, tools: [], finished: true }] }
  return { folder, outputs, profile, workspace, conversation, store: createArtifactStore(profile) }
}

test('finished answer directory plus explicitly listed basenames recovers static files and preserves original prose', async (t) => {
  const answer = '结果位于 `outputs/charts/`：\n- `趋势.png`\n- `渠道.png`\n- `汇总.xlsx`\n还没有生成的 `缺失.png`。'
  const h = await fixture(t, answer)
  await Promise.all([writeFile(join(h.outputs, '趋势.png'), png), writeFile(join(h.outputs, '渠道.png'), png), writeFile(join(h.outputs, '汇总.xlsx'), Buffer.from('PK\x03\x04test-xlsx'))])
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), true)
  const artifacts = h.conversation.turns[0].artifacts
  assert.deepEqual(artifacts.map((artifact) => artifact.kind), ['image', 'image', 'file'])
  assert.deepEqual(artifacts.map((artifact) => artifact.name), ['趋势.png', '渠道.png', '汇总.xlsx'])
  assert.equal(h.conversation.turns[0].answer, answer)
  assert.equal(h.conversation.turns[0].charts, undefined, 'raster images do not become invented interactive charts')
  assert.ok(artifacts.every((artifact) => artifact.scope.runId === legacyArtifactRunId(h.conversation.turns[0].question, answer)))
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), false)
  assert.equal((await h.store.list()).length, 3)
  await rm(join(h.outputs, '趋势.png'))
  const retry = structuredClone(h.conversation); delete retry.turns[0].artifacts
  assert.equal(await recoverLegacyArtifacts(retry, h.workspace, createArtifactStore(h.profile)), true)
  assert.deepEqual(retry.turns[0].artifacts.map((artifact) => artifact.id), artifacts.map((artifact) => artifact.id), 'retry after failed JSON save reuses registered IDs')
})

test('only finished inline/local Markdown targets beneath outputs are considered; no directory scanning or prose execution', async (t) => {
  const h = await fixture(t, '路径 `outputs/charts/`。仅提到 plain.png，执行 `node attack.js`，以及 [网页](https://example.com/remote.png) 不应发布。')
  for (const name of ['plain.png','unlisted.png','remote.png']) await writeFile(join(h.outputs, name), png)
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), false)
  await writeFile(join(h.outputs, 'named.png'), png)
  h.conversation.turns[0].answer = '[查看图片](<outputs/charts/named.png>)'
  h.conversation.turns[0].finished = false
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), false)
  h.conversation.turns[0].finished = true
  assert.equal(await recoverLegacyArtifacts(h.conversation, { ...h.workspace, id: 'wrong' }, h.store), false)
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), true)
  assert.equal(h.conversation.turns[0].artifacts[0].name, 'named.png')
})

test('modern turns with explicit published artifacts do not create a second legacy copy', async (t) => {
  const h = await fixture(t, '已生成 `outputs/charts/modern.png`。')
  const path = join(h.outputs, 'modern.png'); await writeFile(path, png)
  const artifact = await h.store.publishFile({ workspaceId: h.workspace.id, conversationId: h.conversation.id, runId: randomUUID() }, { path, kind: 'image' }, { allowedRoots: [h.workspace.path] })
  h.conversation.turns[0].artifacts = [artifact]
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), false)
  assert.deepEqual(h.conversation.turns[0].artifacts, [artifact])
  assert.equal((await h.store.list()).length, 1)
})

test('absolute local Markdown paths work, but traversal and symlink escapes cannot expose another directory', async (t) => {
  const h = await fixture(t, '')
  const outside = join(h.folder, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.png'), png)
  await symlink(outside, join(h.outputs, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(h.outputs, 'safe.png'), png)
  h.conversation.turns[0].answer = `\`outputs/charts/link/secret.png\` and \`outputs/charts/../../secret.png\` and [安全图片](<${pathToFileURL(join(h.outputs, 'safe.png')).href}>)`
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), true)
  assert.deepEqual(h.conversation.turns[0].artifacts.map((artifact) => artifact.name), ['safe.png'])
})

test('recovery bounds publication at 20 files per turn and 100 per conversation', async (t) => {
  const h = await fixture(t, '')
  await Promise.all(Array.from({ length: 25 }, (_, index) => writeFile(join(h.outputs, `chart-${index}.png`), png)))
  const answer = '`outputs/charts/`\n' + Array.from({ length: 25 }, (_, index) => `\`chart-${index}.png\``).join('\n')
  h.conversation.turns = Array.from({ length: 6 }, (_, index) => ({ question: `问题${index}`, answer, tools: [], finished: true }))
  assert.equal(await recoverLegacyArtifacts(h.conversation, h.workspace, h.store), true)
  assert.deepEqual(h.conversation.turns.map((turn) => turn.artifacts?.length ?? 0), [20,20,20,20,20,0])
  assert.equal((await h.store.list()).length, 100)
})
