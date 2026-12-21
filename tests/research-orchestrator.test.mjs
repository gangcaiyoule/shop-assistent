import test from 'node:test'
import assert from 'node:assert/strict'
import { ResearchJobs } from '../desktop-dist/research-jobs.mjs'
import { createBackgroundResearchTools, createResearchOrchestratorTool } from '../desktop-dist/research-orchestrator.mjs'

const result = (source, query) => ({
  action: 'search', status: 'success', sourceResults: [{
    source, status: 'success', items: [{ refId: `${source}-${query}`, source, kind: 'note', title: query, url: `https://example.com/${source}/${query}` }],
    fetchedAt: new Date().toISOString(), scope: 'search_results', completeness: 'partial', returnedCount: 1, warnings: [],
  }],
})

test('research orchestrator runs independent child agents concurrently', async () => {
  const events = []
  const starts = []
  let active = 0
  let peak = 0
  const tool = createResearchOrchestratorTool(
    { execute: async () => { throw new Error('fallback should not run') } },
    new AbortController().signal,
    (event) => events.push(event),
    true,
    undefined,
    undefined,
    async ({ task }) => {
      starts.push(task.id)
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 25))
      active -= 1
      return result(task.source, task.input.query)
    },
  )
  const response = await tool.handler({ tasks: [
    { id: 'products', role: 'evidence', source: 'xiaohongshu', objective: '爆品', input: { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '杭州下沙爆品' } },
    { id: 'reviews', role: 'xiaohongshu', source: 'xiaohongshu', objective: '评价', input: { action: 'search', sources: ['xiaohongshu'], kind: 'note', query: '杭州下沙评价' } },
    { id: 'prices', role: 'product', source: 'jd', objective: '价格', input: { action: 'search', sources: ['jd'], kind: 'product', query: '商用咖啡机价格' } },
  ] })
  const bundle = JSON.parse(response.content[0].text)
  assert.equal(bundle.completed, 3)
  assert.equal(bundle.tasks.length, 3)
  assert.equal(peak, 3)
  assert.deepEqual(starts.sort(), ['prices', 'products', 'reviews'])
  assert.equal(events.filter((event) => event.type === 'research_task_start').length, 3)
  assert.equal(events.filter((event) => event.type === 'research_task_result').length, 3)
})


test('research orchestrator marks an all-failed bundle as a tool error', async () => {
  const tool = createResearchOrchestratorTool(
    { execute: async () => { throw new Error('fallback should not run') } },
    new AbortController().signal,
    () => {},
    true,
    undefined,
    undefined,
    async ({ task }) => ({
      action: 'search', status: 'failed', sourceResults: [{
        source: task.source, status: 'failed', items: [], fetchedAt: new Date().toISOString(),
        scope: 'search_results', completeness: 'unknown', returnedCount: 0, warnings: [],
        error: { code: 'UPSTREAM_BROKEN', message: '渠道不可用' },
      }],
    }),
  )
  const response = await tool.handler({ tasks: [
    { id: 'one', role: 'product', source: 'jd', objective: '价格', input: { action: 'search', sources: ['jd'], kind: 'product', query: '咖啡机' } },
    { id: 'two', role: 'product', source: 'jd', objective: '评价', input: { action: 'search', sources: ['jd'], kind: 'product', query: '奶茶机' } },
  ] })
  const bundle = JSON.parse(response.content[0].text)
  assert.equal(bundle.completed, 0)
  assert.equal(bundle.failed, 2)
  assert.equal(response.isError, true)
})


const plan = (id) => ({ id, role: 'product', objective: id, source: 'jd', input: { action: 'search', sources: ['jd'], kind: 'product', query: id } })

test('background jobs return before channel completion and resume only unfinished work', async () => {
  const controller = new AbortController()
  const persisted = []
  const seen = []
  const checkpoint = { jobs: [], corrections: ['补查差评'] }
  const jobs = new ResearchJobs(checkpoint, controller.signal, async () => { persisted.push(structuredClone(checkpoint)) }, () => {})
  let startedSlow
  let finishedFast
  const slow = new Promise(resolve => { startedSlow = resolve })
  const fast = new Promise(resolve => { finishedFast = resolve })
  const [start, status] = createBackgroundResearchTools(jobs, {}, event => {
    if (event.type === 'research_task_result' && event.taskId === 'fast') finishedFast()
  }, true, false, undefined, undefined, async ({ task, signal }) => {
    seen.push(task.id)
    if (task.id === 'slow') {
      startedSlow()
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    return result(task.source, task.input.query)
  })
  const started = await start.handler({ tasks: [plan('fast'), plan('slow')] })
  assert.equal(started.isError, undefined)
  assert.equal(jobs.pending, true)
  await Promise.all([slow, fast])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(JSON.parse((await status.handler({})).content[0].text).jobs.map(job => job.status), ['succeeded', 'running'])
  controller.abort(new Error('调研正在暂停。'))
  await jobs.drain()
  assert.equal(persisted.at(-1).jobs[0].result.status, 'succeeded')
  assert.equal(persisted.at(-1).jobs[1].result, undefined)

  let wakes = 0
  const restored = new ResearchJobs(persisted.at(-1), new AbortController().signal, async () => {}, () => { wakes++ })
  createBackgroundResearchTools(restored, {}, () => {}, true, true, undefined, undefined, async ({ task }) => {
    seen.push(task.id)
    return result(task.source, task.input.query)
  })
  await restored.drain()
  assert.deepEqual(seen, ['fast', 'slow', 'slow'])
  assert.deepEqual(restored.list().map(job => job.status), ['succeeded', 'succeeded'])
  assert.equal(wakes, 1)
})

test('changing scope can stop one job and suppress a late result', async () => {
  const checkpoint = { jobs: [], corrections: [] }
  const jobs = new ResearchJobs(checkpoint, new AbortController().signal, async () => {}, () => {})
  let release
  const waiting = new Promise(resolve => { release = resolve })
  const [start, , stop] = createBackgroundResearchTools(jobs, {}, () => {}, true, false, undefined, undefined, async ({ task }) => {
    await waiting
    return result(task.source, task.input.query)
  })
  assert.equal((await start.handler({ tasks: [plan('old'), plan('keep')] })).isError, undefined)
  await stop.handler({ ids: ['old'] })
  release()
  await jobs.drain()
  assert.deepEqual(jobs.list().map(job => job.status), ['cancelled', 'succeeded'])
  assert.equal(checkpoint.jobs[0].result, undefined)
})
