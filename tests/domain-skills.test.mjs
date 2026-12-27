import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { bundledSkillCommandGuidance, bundledSkillGuidance, bundledSkillLaunchOptions, bundledSkillPluginDir, DRINK_INNOVATION_SKILL } from '../desktop-dist/domain-skills.mjs'
import { domainSkillLabel, filterDomainSkills, requestedDomainSkill, slashSkillQuery } from '../desktop-dist/domain-skill-catalog.js'

const root = resolve(import.meta.dirname, '..')

test('the bundled drink-innovation skill is packaged as a local Claude plugin', async () => {
  const plugin = bundledSkillPluginDir()
  assert.equal(plugin, join(root, 'resources', 'skills', 'lantern-drink'))
  const manifest = JSON.parse(await readFile(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'))
  assert.equal(manifest.name, 'lantern-drink')
  const skillDir = join(plugin, 'skills', DRINK_INNOVATION_SKILL)
  const skill = await readFile(join(skillDir, 'SKILL.md'), 'utf8')
  assert.match(skill, /^---\r?\nname: drink-innovation-radar\r?\n/)
  for (const reference of ['query-playbook.md', 'output-templates.md', 'evaluation.md']) await access(join(skillDir, 'references', reference))
  assert.deepEqual(bundledSkillLaunchOptions(), {
    plugins: [{ type: 'local', path: plugin }],
    skills: [DRINK_INNOVATION_SKILL],
  })
})

test('main-agent guidance maps the skill to Lantern tools and makes the research route explicit', () => {
  const text = bundledSkillGuidance({ agentRole: 'main', researchAvailable: true, orchestratorAvailable: true, askUserQuestionAvailable: true }).join('\n')
  assert.match(text, /Skill/)
  assert.match(text, /sources=\["xiaohongshu"\]、kind="note"/)
  assert.match(text, /调研路线必须二选一/)
  assert.match(text, /单一对象、单一渠道、单一搜索目标.*直接调用 `research`/)
  assert.match(text, /复合调研.*2–6.*research_orchestrator/)
  assert.match(text, /主 Agent 不要再用 `research` 重复执行同一批检索/)
  assert.match(text, /使用 `ask_user_question` 工具收集/)
  assert.match(text, /一次只问一个问题/)
  assert.match(text, /发问后等待用户回答/)
  assert.match(text, /不自动发布或回复、不自动调价或改菜单、不照抄未授权配方/)

  const direct = bundledSkillGuidance({ agentRole: 'main', researchAvailable: true, orchestratorAvailable: false }).join('\n')
  assert.match(direct, /没有可用的 `research_orchestrator` 工具/)
  assert.match(direct, /直接使用 `research` 工具/)
  assert.match(direct, /当前没有 `ask_user_question` 提问工具/)
  assert.match(direct, /先用一条简洁文字消息询问/)
})

test('research-worker guidance lets subagents use the skill without asking the user or running the orchestrator', () => {
  const text = bundledSkillGuidance({ agentRole: 'research_worker', researchAvailable: true, orchestratorAvailable: false }).join('\n')
  assert.match(text, /先用 `Skill` 工具加载/)
  assert.match(text, /你是研究子 Agent：不要向用户提问，不调用 `research_orchestrator`/)
  assert.match(text, /按分配到的单渠道 input 直接调用 `research` 工具/)
  assert.match(text, /沿用任务目标里已有信息并标明缺口/)
  assert.match(text, /Read 被禁用.*SKILL\.md/)
  assert.match(text, /供主 Agent 综合/)
  assert.match(text, /不自动发布或回复、不自动调价或改菜单/)
})

test('guidance without research tools refuses to pretend the skill fetched platform evidence', () => {
  const text = bundledSkillGuidance({ agentRole: 'main', researchAvailable: false, orchestratorAvailable: false }).join('\n')
  assert.match(text, /当前没有可用的 `research` 工具/)
  assert.match(text, /不得声称已经检索、读取笔记或取得消费者原话/)
})

test('a leading skill slash command is recognized and translated into an explicit load instruction', () => {
  assert.equal(requestedDomainSkill('/drink-innovation-radar'), DRINK_INNOVATION_SKILL)
  assert.equal(requestedDomainSkill('  /drink-innovation-radar 帮我找秋冬新品'), DRINK_INNOVATION_SKILL)
  assert.equal(requestedDomainSkill('/drink-innovation-radar\n帮我找秋冬新品'), DRINK_INNOVATION_SKILL)
  assert.equal(requestedDomainSkill('/other-skill 帮我看看'), undefined)
  assert.equal(requestedDomainSkill('请用饮品创新雷达帮我看看'), undefined)
  assert.equal(requestedDomainSkill('/drink-innovation-radarx 帮我看看'), undefined)
  assert.match(bundledSkillCommandGuidance('/drink-innovation-radar 帮我找秋冬新品') ?? '', /先用 `Skill` 工具加载/)
  assert.match(bundledSkillCommandGuidance('/drink-innovation-radar') ?? '', /先收集店铺约束/)
  assert.equal(bundledSkillCommandGuidance('帮我找秋冬新品'), undefined)
})

test('the composer only offers the skill while a slash token has no whitespace, and filters it by name or title', () => {
  assert.equal(slashSkillQuery('/'), '')
  assert.equal(slashSkillQuery('  /drink'), 'drink')
  assert.equal(slashSkillQuery('/饮品'), '饮品')
  assert.equal(slashSkillQuery('/drink-innovation-radar '), undefined)
  assert.equal(slashSkillQuery('/drink-innovation-radar 帮我看看'), undefined)
  assert.equal(slashSkillQuery('你好 /drink'), undefined)
  assert.deepEqual(filterDomainSkills('').map((skill) => skill.name), [DRINK_INNOVATION_SKILL])
  assert.deepEqual(filterDomainSkills('饮品').map((skill) => skill.name), [DRINK_INNOVATION_SKILL])
  assert.deepEqual(filterDomainSkills('drink').map((skill) => skill.name), [DRINK_INNOVATION_SKILL])
  assert.deepEqual(filterDomainSkills('不存在'), [])
  assert.equal(domainSkillLabel('lantern-drink:drink-innovation-radar'), '饮品创新雷达')
  assert.equal(domainSkillLabel('/drink-innovation-radar'), '饮品创新雷达')
  assert.equal(domainSkillLabel('another-skill'), 'another-skill')
})
