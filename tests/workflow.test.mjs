import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import ts from 'typescript'

// Compile the renderer's pure projection without pulling in React or the desktop runtime.
const compile = async path => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const uri = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const labels = uri(await compile('../desktop/research-sources.ts'))
const model = (await compile('../frontend/src/components/workflow/workflow-model.ts')).replace("'../../../../desktop/research-sources'", JSON.stringify(labels))
const { buildWorkflow, workflowResult } = await import(uri(model))
const sourceResult = (source, refId = 'ref', extra = {}) => ({ source, status: 'success', items: [{ refId, url: `https://example.com/${refId}`, title: '商品资料' }], ...extra })
const call = (id, source, action = 'search', extra = {}) => ({ call_id: id, tool: 'research', input: { action, sources: [source], query: '热饮原料', ...extra }, ok: true, result: { status: 'success', sourceResults: [sourceResult(source)] } })

test('projects all currently implemented channels, including Suning', () => {
  const graph = buildWorkflow(['xiaohongshu', 'jd', 'suning'].map(s => call(s, s)), false, '如何上新？')
  assert.equal(graph.channelCount, 3)
  assert.equal(graph.callCount, 3)
  assert.equal(graph.nodes.find(n => n.id === 'channel:suning').title, '苏宁易购')
  assert.equal(graph.nodes[0].description, '如何上新？')
})
test('links past references only, scoped by channel; unknown references fall back to channel', () => {
  const graph = buildWorkflow([call('first', 'suning'), call('read', 'suning', 'read', { target: 'ref' }), call('other', 'jd', 'read', { target: 'ref' }), call('missing', 'jd', 'read', { target: 'unknown' })])
  assert.equal(graph.edges.find(e => e.target === 'call:read:suning').source, 'call:first:suning')
  assert.equal(graph.edges.find(e => e.target === 'call:other:jd').source, 'channel:jd')
  assert.equal(graph.edges.find(e => e.target === 'call:missing:jd').source, 'channel:jd')
  assert.ok(graph.nodes.find(n => n.id === 'call:read:suning').position.x > graph.nodes.find(n => n.id === 'call:first:suning').position.x)
})
test('partial multi-source results preserve the state of each source', () => {
  const c = call('mixed', 'jd'); c.input.sources.push('suning'); c.result.status = 'partial'
  c.result.sourceResults.push(sourceResult('suning', 'bad', { status: 'failed', items: [], error: { message: '需要登录' } }))
  const graph = buildWorkflow([c])
  assert.equal(graph.nodes.find(n => n.id === 'call:mixed:jd').state, 'completed')
  assert.equal(graph.nodes.find(n => n.id === 'call:mixed:suning').state, 'failed')
  assert.equal(graph.nodes[0].state, 'partial')
})
test('a pending call becomes unfinished when the turn ends; failed attempts remain visible', () => {
  const c = { call_id: 'pending', tool: 'research', input: { action: 'read', sources: ['suning'] } }
  assert.equal(buildWorkflow([c], true).nodes.find(n => n.kind === 'call').state, 'running')
  assert.equal(buildWorkflow([c], false).nodes.find(n => n.kind === 'call').state, 'unfinished')
  assert.equal(buildWorkflow([{ ...c, ok: false, result: { error: '调用已中断。' } }]).nodes.find(n => n.kind === 'call').state, 'cancelled')
})
test('restores legacy JSON results and discovers channels from their results', () => {
  const c = call('legacy', 'suning'); delete c.input.sources
  c.result = JSON.stringify(c.result)
  assert.equal(buildWorkflow([c]).nodes.find(n => n.kind === 'channel').title, '苏宁易购')
  assert.deepEqual(workflowResult([{ type: 'text', text: '{"status":"success"}' }]), { status: 'success' })
  assert.deepEqual(workflowResult('not JSON'), {})
})
test('supports data and web operations, ignores unrelated file tools, has unique non-overlapping default positions', () => {
  const calls = [{ call_id: 'data', tool: 'query_table', input: {}, result: { rows: [] } }, { call_id: 'shell', tool: 'Bash', input: {} },
    ...Array.from({ length: 4 }, (_, i) => call(String(i), 'suning')), { call_id: 'web', tool: 'WebSearch', input: { query: '热饮' }, result: '结果' }]
  const g = buildWorkflow(calls)
  assert.equal(g.callCount, 6)
  assert.equal(g.channelCount, 3)
  assert.equal(new Set(g.nodes.map(n => `${n.position.x},${n.position.y}`)).size, g.nodes.length)
  assert.deepEqual(buildWorkflow(calls), g)
  assert.deepEqual(buildWorkflow([]).nodes, [])
})
