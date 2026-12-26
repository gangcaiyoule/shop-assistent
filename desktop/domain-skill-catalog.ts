export const DRINK_INNOVATION_SKILL = 'drink-innovation-radar'

export const domainSkills = [
  {
    name: DRINK_INNOVATION_SKILL,
    command: '/drink-innovation-radar',
    title: '饮品创新雷达',
    summary: '咖啡、奶茶等饮品店上新：找方向、看证据、定小试',
  },
] as const

export type DomainSkillOption = (typeof domainSkills)[number]

/** The partial slash token while the user is choosing a skill, before any whitespace. */
export function slashSkillQuery(draft: string) {
  return /^\s*\/([^\s]*)$/.exec(draft)?.[1]
}

export function filterDomainSkills(query: string): readonly DomainSkillOption[] {
  const term = query.trim().toLowerCase()
  if (!term) return domainSkills
  return domainSkills.filter((skill) => [skill.name, skill.title, skill.summary].some((value) => value.toLowerCase().includes(term)))
}

/** A leading, known skill command; ordinary prose and unknown slashes stay ordinary text. */
export function requestedDomainSkill(message: string) {
  const command = /^\s*\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/i.exec(message)?.[1]?.toLowerCase()
  return domainSkills.find((skill) => skill.name === command)?.name
}

/** Translate SDK/plugin-qualified skill names into the product-facing title. */
export function domainSkillLabel(value: string) {
  const name = value.replace(/^\//, '').split(':').at(-1) ?? value
  return domainSkills.find((skill) => skill.name === name)?.title ?? value
}
