import test from 'node:test'
import assert from 'node:assert/strict'
import { createResearchOrchestratorTool } from '../desktop-dist/research-orchestrator.mjs'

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
