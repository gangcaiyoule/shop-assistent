import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { UserQuestion, UserQuestionAnswer, UserQuestionCard } from '../../../desktop/user-question-contract.mjs'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Check, Pencil } from '@/components/icons'

type SubmitAnswer = (runId: string, cardId: string, answers: UserQuestionAnswer[]) => Promise<boolean>

export function QuestionDock({ runId, card, onSubmit, disabled = false }: {
  runId: string
  card: UserQuestionCard
  onSubmit: SubmitAnswer
  disabled?: boolean
}) {
  const question = card.questions[0]
  if (!question) return null
  return <QuestionCard key={card.id} runId={runId} cardId={card.id} question={question} onSubmit={onSubmit} disabled={disabled} />
}

function QuestionCard({ runId, cardId, question, onSubmit, disabled }: {
  runId: string
  cardId: string
  question: UserQuestion
  onSubmit: SubmitAnswer
  disabled: boolean
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const [pendingAction, setPendingAction] = useState<'submit' | 'skip' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const section = useRef<HTMLElement>(null)
  const customInput = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const customId = useId()
  const options = question.options ?? []
  const multi = question.multi_select === true
  const busy = pendingAction !== null || disabled
  const hasAnswer = selected.length > 0 || custom.trim().length > 0

  useEffect(() => {
    const first = section.current?.querySelector<HTMLElement>('[data-slot="radio-group-item"], [data-slot="checkbox"]')
    ;(first ?? customInput.current)?.focus({ preventScroll: true })
  }, [])

  function chooseSingle(value: string) {
    setSelected([value])
    setCustom('')
    setError(null)
  }

  function toggleMulti(label: string, checked: boolean) {
    setSelected((current) => checked ? [...current, label] : current.filter((item) => item !== label))
    setError(null)
  }

  async function answer(action: 'submit' | 'skip') {
    if (busy) return
    const text = custom.trim()
    const value: UserQuestionAnswer = action === 'skip'
      ? { id: question.id, selected: [] }
      : {
          id: question.id,
          selected: multi ? selected : text ? [] : selected.slice(0, 1),
          ...(text ? { custom: text } : {}),
        }
    if (action === 'submit' && value.selected.length === 0 && !value.custom) {
      setError('请选择一个选项，或填写你的答案。')
      return
    }
    setPendingAction(action)
    setError(null)
    const accepted = await onSubmit(runId, cardId, [value])
    if (!accepted) {
      setPendingAction(null)
      setError('回答未发送，请重试。')
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void answer('submit')
  }

  return <section ref={section} className="chat-width question-card" aria-labelledby={titleId} aria-describedby={question.description ? descriptionId : undefined} aria-busy={busy || undefined}>
    <div className="question-head">
      <span className="question-eyebrow">{question.header ?? '需要你确认'}</span>
      <span className="question-status"><i aria-hidden="true" />{multi ? '可多选 · 等待你的回答' : '等待你的回答'}</span>
    </div>
    <h2 id={titleId} className="question-title">{question.question}</h2>
    {question.description && <p id={descriptionId} className="question-description">{question.description}</p>}
    <form onSubmit={submit}>
      {options.length > 0 && (multi
        ? <div className="question-options" role="group" aria-labelledby={titleId}>
            {options.map((option, index) => {
              const checked = selected.includes(option.label)
              return <label key={option.label} className="question-option" data-selected={checked || undefined}>
                <Checkbox checked={checked} disabled={busy} onCheckedChange={(value) => toggleMulti(option.label, value === true)} className="sr-only" aria-label={`${option.label}${option.description ? `：${option.description}` : ''}`} />
                <span className="question-number" aria-hidden="true">{checked ? <Check size={13} /> : index + 1}</span>
                <span className="question-option-copy"><span className="question-option-title">{option.label}</span>{option.description && <span className="question-option-desc">{option.description}</span>}</span>
              </label>
            })}
          </div>
        : <RadioGroup className="question-options" value={selected[0] ?? ''} onValueChange={chooseSingle} disabled={busy} aria-labelledby={titleId}>
            {options.map((option, index) => {
              const active = selected.includes(option.label)
              return <label key={option.label} className="question-option" data-selected={active || undefined}>
                <RadioGroupItem value={option.label} className="sr-only" />
                <span className="question-number" aria-hidden="true">{index + 1}</span>
                <span className="question-option-copy"><span className="question-option-title">{option.label}</span>{option.description && <span className="question-option-desc">{option.description}</span>}</span>
              </label>
            })}
          </RadioGroup>)}
      <label className="question-other" htmlFor={customId}>
        <Pencil aria-hidden="true" />
        <input ref={customInput} id={customId} className="question-other-input" value={custom} disabled={busy}
          aria-label="其他答案"
          placeholder={options.length > 0 ? '其他：输入你的答案或补充说明' : '请输入你的答案'}
          onChange={(event) => {
            setCustom(event.target.value)
            if (!multi) setSelected([])
            setError(null)
          }} />
      </label>
      {error && <p className="question-error" role="alert">{error}</p>}
      <div className="question-footer">
        <span className="question-footer-hint">不确定可以跳过，我会先按假设继续。</span>
        <div className="question-actions">
          <Button type="button" variant="ghost" size="sm" className="question-skip" disabled={busy} onClick={() => void answer('skip')}>{pendingAction === 'skip' ? '跳过中…' : '跳过'}</Button>
          <Button type="submit" size="sm" className="question-submit" disabled={busy || !hasAnswer}>{pendingAction === 'submit' ? '提交中…' : '提交答案'}</Button>
        </div>
      </div>
    </form>
  </section>
}
