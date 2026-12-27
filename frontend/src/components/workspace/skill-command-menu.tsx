import type { DomainSkillOption } from '../../../../desktop/domain-skill-catalog'

export const SKILL_COMMAND_MENU_ID = 'skill-command-menu'

export function skillCommandOptionId(skill: DomainSkillOption) {
  return `skill-command-${skill.name}`
}

export function SkillCommandMenu({ skills, activeIndex, onActive, onSelect }: {
  skills: readonly DomainSkillOption[]
  activeIndex: number
  onActive: (index: number) => void
  onSelect: (skill: DomainSkillOption) => void
}) {
  if (!skills.length) return null
  return <div id={SKILL_COMMAND_MENU_ID} className="skill-command-menu" role="listbox" aria-label="选择 Skill">
    {skills.map((skill, index) => {
      const active = index === activeIndex
      return <button key={skill.name} id={skillCommandOptionId(skill)} type="button" role="option" aria-selected={active}
        className="skill-command-option" data-active={active ? 'true' : undefined} tabIndex={-1}
        onMouseEnter={() => onActive(index)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onSelect(skill)}>
        <span className="skill-command-copy">
          <span className="skill-command-heading"><span className="skill-command-title">{skill.title}</span><span className="skill-command-name">{skill.name}</span></span>
          <span className="skill-command-summary">{skill.summary}</span>
        </span>
      </button>
    })}
  </div>
}
