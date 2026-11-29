import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { createArtifactTools } from '../desktop-dist/artifact-tools.mjs'
import { validateChartSpec } from '../desktop-dist/chart-spec.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64')
const scope = () => ({ workspaceId: 'default', runId: randomUUID(), conversationId: randomUUID() })
const result = () => ({ resultId: randomUUID(), columns: [{ key: 'day', label: '日期', kind: 'date' }, { key: 'sales', label: '销售额', kind: 'number', unit: '元' }, { key: 'orders', label: '订单数', kind: 'number', unit: '单' }], rows: [{ day: '2026-11-29', sales: 240, orders: 12 }, { day: '2026-11-30', sales: 160, orders: 8 }], sources: [] })
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'shop-artifacts-')), profile = join(folder, 'profile'), workspace = join(folder, 'workspace')
  await Promise.all([mkdir(profile), mkdir(workspace)])
  t.after(async () => { if (!resolve(folder).startsWith(resolve(tmpdir()) + sep)) throw new Error('Invalid cleanup path'); await rm(folder, { recursive: true, force: true }) })
  return { folder, profile, workspace, store: createArtifactStore(profile), owner: scope() }
}

test('published image is a verified immutable copy, exposes no path, and survives source deletion and restart', async (t) => {
  const { profile, workspace, store, owner } = await fixture(t)
  const path = join(workspace, '经营趋势.png'); await writeFile(path, png)
  const artifact = await store.publishFile(owner, { path, title: '经营趋势', kind: 'image' }, { allowedRoots: [workspace] })
  assert.equal(artifact.kind, 'image'); assert.equal(artifact.width, 1); assert.equal(artifact.height, 1)
  assert.equal(artifact.sizeBytes, png.length)
  assert.deepEqual(artifact.scope, owner)
  assert.equal(JSON.stringify(artifact).includes(workspace), false)
  await rm(path)
  const restart = createArtifactStore(profile)
  assert.equal((await restart.list({ conversationId: owner.conversationId }))[0].id, artifact.id)
  const preview = await restart.preview(artifact.id)
  assert.equal(preview.dataUrl, `data:image/png;base64,${png.toString('base64')}`)
  const destination = join(workspace, '另存图片.png')
  await restart.copyTo(artifact.id, destination)
  assert.deepEqual(await readFile(destination), png)
  await assert.rejects(restart.preview('../../outside'))
})

test('missing files, masquerading images, incomplete images, oversized pixels and escape links are rejected before publication', async (t) => {
  const { folder, workspace, store, owner } = await fixture(t)
  const publish = (path) => store.publishFile(owner, { path, kind: 'image' }, { allowedRoots: [workspace] })
  await assert.rejects(publish(join(workspace, 'absent.png')), /不存在/)
  const fake = join(workspace, 'fake.png'); await writeFile(fake, '<html>not an image</html>')
  await assert.rejects(publish(fake), /完整/)
  const incomplete = join(workspace, 'incomplete.png'); await writeFile(incomplete, png.subarray(0, 40))
  await assert.rejects(publish(incomplete), /完整/)
  const corrupt = join(workspace, 'corrupt.png'), corruptBytes = Buffer.from(png); corruptBytes[42] ^= 1
  await writeFile(corrupt, corruptBytes); await assert.rejects(publish(corrupt), /校验/)
  const tooLarge = Buffer.from(png); tooLarge.writeUInt32BE(20_000, 16); tooLarge.writeUInt32BE(20_000, 20)
  const large = join(workspace, 'large.png'); await writeFile(large, tooLarge)
  await assert.rejects(publish(large), /像素/)
  const outside = join(folder, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.png'), png)
  const link = join(workspace, 'linked'); await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(publish(join(link, 'secret.png')), /授权/)
  assert.equal((await store.list()).length, 0)
})

test('download metadata accepts a real report and blocks executable or active web content', async (t) => {
  const { workspace, store, owner } = await fixture(t)
  const path = join(workspace, 'record.json'); await writeFile(path, '{"sales":240}')
  const artifact = await store.publishFile(owner, { path }, { allowedRoots: [workspace] })
  assert.equal(artifact.kind, 'file'); assert.equal(artifact.mimeType, 'application/json')
  assert.equal(await store.preview(artifact.id), null)
  for (const name of ['bad.html', 'bad.exe', 'bad.svg']) {
    const path = join(workspace, name); await writeFile(path, 'not allowed')
    await assert.rejects(store.publishFile(owner, { path }, { allowedRoots: [workspace] }), /不支持/)
  }
  const saved = await store.resolvePath(artifact.id)
  await writeFile(saved.path, '{"sales":999}')
  await assert.rejects(store.resolvePath(artifact.id), /改变或损坏/)
})

test('listing isolates malformed and missing records across scopes while direct access still reports corruption', async (t) => {
  const { profile, workspace, store, owner } = await fixture(t)
  const path = join(workspace, 'report.txt'); await writeFile(path, 'verified report')
  const first = await store.publishFile(owner, { path }, { allowedRoots: [workspace] })
  const otherOwner = { ...scope(), workspaceId: 'other-workspace' }
  const second = await store.publishFile(otherOwner, { path }, { allowedRoots: [workspace] })
  const malformed = await store.publishFile(otherOwner, { path }, { allowedRoots: [workspace] })
  const recordPath = join(dirname((await store.resolvePath(malformed.id)).path), 'record.json')
  await writeFile(recordPath, '{broken metadata')
  const missing = randomUUID(); await mkdir(join(profile, 'artifacts', missing))
  const restart = createArtifactStore(profile)
  assert.deepEqual((await restart.list()).map((artifact) => artifact.id).sort(), [first.id, second.id].sort())
  assert.deepEqual((await restart.list({ workspaceId: owner.workspaceId, conversationId: owner.conversationId })).map((artifact) => artifact.id), [first.id])
  assert.deepEqual((await restart.list({ workspaceId: otherOwner.workspaceId })).map((artifact) => artifact.id), [second.id])
  await assert.rejects(restart.preview(malformed.id))
  await assert.rejects(restart.resolvePath(malformed.id))
  await assert.rejects(restart.preview(missing))
  assert.equal(await readFile(recordPath, 'utf8'), '{broken metadata', 'listing never replaces or deletes damaged user data')
})

test('datasets persist within a conversation across runs, never cross a workspace or independent task run', async (t) => {
  const { profile, store, owner } = await fixture(t), data = result()
  await store.saveResult(owner, data)
  const restart = createArtifactStore(profile)
  assert.deepEqual(await restart.getResult({ ...owner, runId: randomUUID() }, data.resultId), data)
  assert.equal(await restart.getResult({ ...owner, workspaceId: 'other' }, data.resultId), undefined)
  assert.equal(await restart.getResult({ ...owner, conversationId: randomUUID() }, data.resultId), undefined)
  const taskOwner = { workspaceId: 'default', runId: randomUUID(), taskId: randomUUID() }
  await store.saveResult(taskOwner, data)
  assert.equal(await restart.getResult({ ...taskOwner, runId: randomUUID() }, data.resultId), undefined)
  await assert.rejects(store.saveResult(owner, { ...data, rows: [{ day: '2026-11-29', sales: 999, orders: 12 }] }), /编号已存在/)
})

test('empty query results and disjoint source ranges persist without pretending they can be charted', async (t) => {
  const { store, owner } = await fixture(t)
  const data = { ...result(), rows: [], sources: Array.from({ length: 70 }, (_, index) => ({ fileId: 'book', sheetId: 'Sales', range: `A${index * 2 + 2}:C${index * 2 + 2}` })) }
  await store.saveResult(owner, data)
  assert.deepEqual(await store.getResult(owner, data.resultId), data)
  assert.match(validateChartSpec(data, { resultId: data.resultId, title: '空查询', xKey: 'day', yKey: 'sales', type: 'line' }), /没有可绘制/)
  assert.equal((await store.list()).length, 0)
})

test('multi-metric combo chart is persisted and validated; mixed units need independent axes or panels', async (t) => {
  const { store, owner, profile } = await fixture(t), data = result()
  const spec = { resultId: data.resultId, title: '销售额与订单', type: 'combo', xKey: 'day', yKey: 'sales', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', type: 'line', axis: 'right' }] }
  assert.equal(validateChartSpec(data, spec), undefined)
  assert.match(validateChartSpec(data, { ...spec, series: [{ yKey: 'sales' }, { yKey: 'orders' }] }), /单位/)
  assert.match(validateChartSpec(data, { ...spec, series: [{ yKey: 'sales', type: 'line', stack: 'a' }] }), /堆叠/)
  const payload = { chartId: randomUUID(), spec, result: data }
  const artifact = await store.saveChart(owner, payload)
  assert.equal(artifact.kind, 'chart'); assert.equal(artifact.chartId, payload.chartId)
  assert.deepEqual(await createArtifactStore(profile).chart(artifact.id), payload)
  assert.equal((await store.saveChart(owner, payload)).id, artifact.id, 'same chart publication is idempotent')
  assert.equal((await store.list()).length, 1)
})

test('tools register script CSV, render a saved dataset in a later run, and emit metadata only for existing files', async (t) => {
  const { workspace, store, owner } = await fixture(t), events = []
  await writeFile(join(workspace, 'report.csv'), 'day,sales,orders\r\n2026-11-29,240,12\r\n2026-11-30,160,8\r\n')
  const create = (scope) => createArtifactTools({ store, scope, cwd: workspace, allowedRoots: [workspace], emit: (event) => events.push(event) })
  const first = create(owner)
  const invoke = async (api, name, input) => { const reply = await api.tools.find((entry) => entry.name === name).handler(input); return { ...reply, value: JSON.parse(reply.content[0].text) } }
  const registered = await invoke(first, 'register_dataset', { path: 'report.csv' })
  assert.equal(registered.isError, undefined); assert.equal(registered.value.rowCount, 2)
  const later = create({ ...owner, runId: randomUUID() })
  const chart = await invoke(later, 'register_chart', { resultId: registered.value.resultId, title: '多指标', xKey: 'day', type: 'combo', series: [{ yKey: 'sales', type: 'bar' }, { yKey: 'orders', axis: 'right', type: 'line' }] })
  assert.equal(chart.isError, undefined)
  assert.ok(events.some((event) => event.type === 'chart_ready'))
  assert.ok(events.some((event) => event.type === 'artifact_ready' && event.artifact.kind === 'chart'))
  const missing = await invoke(later, 'show_image', { path: 'does-not-exist.png' })
  assert.equal(missing.isError, true)
  assert.equal(events.filter((event) => event.type === 'artifact_ready').length, 1)
  await writeFile(join(workspace, 'real.png'), png)
  const shown = await invoke(later, 'show_image', { path: 'real.png' })
  assert.equal(shown.value.artifact.kind, 'image')
  assert.equal(JSON.stringify(events).includes(png.toString('base64')), false, 'binary data must not bloat IPC or persisted tool history')
})
