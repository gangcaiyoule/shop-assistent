import { resolve, join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskResearchOnly, taskExecutionMessage, agentBuiltinTools, sdkFailureMessage, researchOutputAllowed } from '../desktop-dist/agent-policy.mjs'

test('market research uses web channels without local tools or a workspace-reading instruction', () => {
  const task = { title: '调研原料价格', prompt: '去调研一下我们咖啡店原料价格是否有变化，有什么应对策略' }
  assert.equal(taskResearchOnly(task), true)
  const prompt = taskExecutionMessage(task, 'C:/private/shop-data')
  assert.doesNotMatch(prompt, /C:\/private\/shop-data/)
  assert.match(prompt, /没有历史可比价格时明确说明/)
  assert.match(prompt, /不主动编写脚本/)
  const tools = agentBuiltinTools(true, true)
  assert.ok(tools.includes('WebSearch'))
  assert.ok(tools.includes('WebFetch'))
  for (const tool of ['Read', 'Glob', 'Grep', 'Bash', 'Edit']) assert.ok(!tools.includes(tool))
  assert.deepEqual(agentBuiltinTools(false, true), ['Write'])
})

test('explicit local-data tasks keep their tools, and a negative instruction does not authorize local reads', () => {
  for (const prompt of ['读取工作目录中的采购记录，比较市场行情', '结合本地采购记录调研原料价格', '分析经营数据，调研提价方案']) assert.equal(taskResearchOnly({ prompt }), false)
  assert.equal(taskResearchOnly({ prompt: '调研市场，不要读取本地文件' }), true)
  assert.equal(taskResearchOnly({ prompt: '调研并对比市场价格，生成报告文件' }), true)
  assert.equal(taskResearchOnly({ prompt: '调研市场', references: [{ id: 'selected' }] }), false)
  assert.ok(agentBuiltinTools(true, false).includes('Bash'))
})

test('SDK result failures expose the actual stop category and preserve evidence', () => {
  assert.match(sdkFailureMessage({ subtype: 'error_max_turns' }), /轮数上限/)
  assert.match(sdkFailureMessage({ subtype: 'error_max_budget_usd' }), /费用上限/)
  assert.match(sdkFailureMessage({ subtype: 'error_during_execution' }), /error_during_execution/)
})


test('network research can write a requested deliverable only inside its own outputs', () => {
  const workspace = resolve('output', 'isolated-task')
  assert.equal(researchOutputAllowed(workspace, 'outputs/report.md'), true)
  assert.equal(researchOutputAllowed(workspace, join(workspace, 'outputs', 'report.md')), true)
  for (const path of [undefined, '', '../private.xlsx', 'inputs/source.xlsx', 'outputs/../../private.xlsx', 'outputs-other/report.md', 'outputs', join(workspace, '..', 'shop-data.xlsx')]) assert.equal(researchOutputAllowed(workspace, path), false, String(path))
})
