import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DRINK_INNOVATION_SKILL, requestedDomainSkill } from './domain-skill-catalog.js'

export type AgentRole = 'main' | 'research_worker'

export { DRINK_INNOVATION_SKILL }
const DRINK_INNOVATION_PLUGIN = 'lantern-drink'

/**
 * Resolve the local Claude plugin bundled with Lantern. The plugin carries its
 * own manifest and skills, so loading it does not depend on the conversation's
 * workspace or on Claude Code's filesystem settings discovery.
 */
export function bundledSkillPluginDir() {
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [join(resources, 'skills', DRINK_INNOVATION_PLUGIN)] : []),
    join(project, 'resources', 'skills', DRINK_INNOVATION_PLUGIN),
  ]
  const plugin = candidates.find((directory) => existsSync(join(directory, '.claude-plugin', 'plugin.json')))
  if (!plugin) throw new Error('内置饮品创新 Skill 资源缺失，请检查应用安装包。')
  return plugin
}

export function bundledSkillLaunchOptions() {
  return {
    plugins: [{ type: 'local' as const, path: bundledSkillPluginDir() }],
    skills: [DRINK_INNOVATION_SKILL],
  }
}

/** The SDK prompt normally starts with Lantern's context, so translate an explicit /command here. */
export function bundledSkillCommandGuidance(message: string) {
  const skill = requestedDomainSkill(message)
  if (!skill) return undefined
  return `用户在输入框明确选择了内置 Skill \`${skill}\`（饮品创新雷达）。请先用 \`Skill\` 工具加载该 Skill，再执行命令后面的请求；如果命令后没有任务内容，加载后按该 Skill 先收集店铺约束。`
}

const noAutoActions = '仍须遵守：不自动发布或回复、不自动调价或改菜单、不照抄未授权配方、商标或文案，不做医疗、养生、减肥等功效承诺；对外写入必须另行取得明确授权。'

/**
 * Host-specific routing for the bundled skill. The skill itself stays
 * host-neutral; this tells Lantern's agents which real tools implement it and
 * which of the two research routes they should take.
 */
export function bundledSkillGuidance({ agentRole, researchAvailable, orchestratorAvailable, askUserQuestionAvailable = false }: {
  agentRole: AgentRole
  researchAvailable: boolean
  orchestratorAvailable: boolean
  askUserQuestionAvailable?: boolean
}) {
  if (!researchAvailable) {
    return [
      `本会话已启用内置 Skill \`${DRINK_INNOVATION_SKILL}\`（饮品创新雷达）。若任务与饮品新品、季节上新、原料或风味调研有关，先用 \`Skill\` 工具加载它。`,
      '当前没有可用的 `research` 工具，无法取得小红书或其他渠道的实际资料。按 Skill 的要求明确说明研究受限，只给待验证假设、检索计划或请用户先连接渠道；不得声称已经检索、读取笔记或取得消费者原话。',
      noAutoActions,
    ]
  }

  if (agentRole === 'research_worker') {
    return [
      `本会话已启用内置 Skill \`${DRINK_INNOVATION_SKILL}\`（饮品创新雷达）。若任务与咖啡、奶茶等饮品的新品、季节上新、原料或风味调研有关，先用 \`Skill\` 工具加载，并遵循其中的检索、来源分类和证据分级规则。`,
      '你是研究子 Agent：不要向用户提问，不调用 `research_orchestrator`，也不要改变或扩大编排任务。按分配到的单渠道 input 直接调用 `research` 工具（sources、kind 等以 input 为准）；需要时用返回的 refId 继续 read 或 comments。如果缺少店铺约束，沿用任务目标里已有信息并标明缺口，不要等待用户。',
      '本会话没有 `research_orchestrator` 工具；其他通用提示中若提到它，以本条为准。本会话的 Read 被禁用，不要尝试打开 Skill 的 references 或本地文件；直接按已加载的 SKILL.md 和本条执行：按变量矩阵生成关键词，区分普通消费者、品牌广告、招商和店主自述，记录日期与样本限制。你的交付供主 Agent 综合：保留来源、日期、来源类型、原话或字段、样本范围和不确定性，不编造；不要越权输出完整的最终方向卡、最终菜单建议或小试决策，除非任务目标明确要求。',
      noAutoActions,
    ]
  }

  return [
    `本会话已启用内置 Skill \`${DRINK_INNOVATION_SKILL}\`（饮品创新雷达）。当用户要研究咖啡、奶茶等饮品店的创新产品、季节上新，或判断某个原料、风味、品类是否值得做时，先用 \`Skill\` 工具加载它，再按其流程执行；不要只凭目录摘要推断其内容。`,
    '在 Lantern 中，该 Skill 的小红书搜索、正文、评论统一通过 \`research\` 工具完成：sources=["xiaohongshu"]、kind="note"；按其真实能力使用 sort、publishTime，先 search，再用返回的 refId 执行 read 或 comments。不要声称使用不存在的平台工具。',
    orchestratorAvailable
      ? '调研路线必须二选一：只有单一对象、单一渠道、单一搜索目标时，按 Skill 的计划直接调用 `research`；多主题、多关键词、多风味或多场景等复合调研，必须把 Skill 的检索计划拆成 2–6 个独立只读任务交给 `research_orchestrator`，每个任务只允许一个 source 且 input.sources 必须与 source 一致。选定编排器后，主 Agent 不要再用 `research` 重复执行同一批检索；收到 ResearchBundle 或用 research_jobs 取得结果后，再按 Skill 综合。子 Agent 也会加载同一 Skill。'
      : '当前没有可用的 `research_orchestrator` 工具；不要提及、等待或尝试调用它。按 Skill 的检索计划直接使用 `research` 工具，一次一个明确目标，按实际返回推进。',
    askUserQuestionAvailable
      ? '若用户尚未提供店铺约束，使用 `ask_user_question` 工具收集：一次只问一个问题，每个问题提供 2–8 个清晰选项和可选说明；界面会自动提供“其他”和“跳过”。发问后等待用户回答，再根据回答决定下一题；不要再用文字重复同一批问题，也不要替用户选择或编造答案。若用户要求先给结果，或用户已回答足够信息，则继续执行并按要求标明假设。如果当前会话的 Read 工具不可用，不要尝试打开 Skill 的 references，直接按 SKILL.md 正文执行。'
      : '当前没有 `ask_user_question` 提问工具：若缺少店铺约束，先用一条简洁文字消息询问最关键的 3–5 项。无人值守任务或用户要求先给结果时，按已有信息继续并标明假设。如果当前会话的 Read 工具不可用，不要尝试打开 Skill 的 references，直接按 SKILL.md 正文执行。',
    noAutoActions,
    '小红书未连接、需要登录、被限流或工具不可用时，如实说明缺口；不要把公开网页索引样本说成站内完整样本，也不要编造笔记、日期、互动量或消费者原话。',
  ]
}
