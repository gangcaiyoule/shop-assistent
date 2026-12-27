import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import type { ChatEvent } from './protocol.js'
import {
  askUserQuestionInputSchema,
  type AskUserQuestionInput,
  type UserQuestionAnswer,
  type UserQuestionCard,
} from './user-question-contract.mjs'

type Emit = (event: ChatEvent) => void

type PendingQuestion = {
  card: UserQuestionCard
  resolve: (answers: UserQuestionAnswer[]) => void
  reject: (error: Error) => void
  settled: boolean
}

/**
 * Owns the blocking question waits for one interactive run. The tool stays
 * pending until the matching answer command arrives, the user skips, or the
 * run is aborted. Subagents, scheduled tasks and unattended channels never
 * receive an instance.
 */
export class UserQuestions {
  private readonly pending = new Map<string, PendingQuestion>()
  private closed = false
  private readonly abortListener = () => this.close('本轮任务已停止，问题已取消。')

  constructor(private readonly signal: AbortSignal, private readonly emit: Emit) {
    signal.addEventListener('abort', this.abortListener, { once: true })
  }

  get waiting() { return this.pending.size > 0 }

  async ask(raw: AskUserQuestionInput): Promise<UserQuestionAnswer[]> {
    if (this.closed) throw new Error('本轮任务已结束，无法继续提问。')
    this.signal.throwIfAborted()
    const input = askUserQuestionInputSchema.parse(raw)
    const question = input.questions[0]
    if (question.multi_select === true && !question.options?.length) throw new Error('多选题必须提供选项。')
    if (question.options && new Set(question.options.map((option) => option.label)).size !== question.options.length) {
      throw new Error('选项名称不能重复。')
    }
    if (this.pending.size) throw new Error('上一道问题还没有回答，请先等待用户。')
    const card: UserQuestionCard = { id: randomUUID(), state: 'waiting', questions: input.questions }
    return new Promise<UserQuestionAnswer[]>((resolve, reject) => {
      this.pending.set(card.id, { card, resolve, reject, settled: false })
      this.emit({ type: 'user_question', card: structuredClone(card) })
      if (this.signal.aborted) this.close('本轮任务已停止，问题已取消。')
    })
  }

  answer(cardId: string, rawAnswers: UserQuestionAnswer[]) {
    const pending = this.pending.get(cardId)
    if (!pending || pending.settled) throw new Error('这个问题已经结束，请继续当前对话。')
    if (this.closed || this.signal.aborted) throw new Error('本轮任务已结束，请重新发起。')
    const question = pending.card.questions[0]
    const answer = rawAnswers[0]
    if (rawAnswers.length !== 1 || !answer || answer.id !== question.id) throw new Error('答案与当前问题不匹配。')
    const options = question.options ?? []
    const selected = [...new Set(answer.selected)]
    if (selected.some((label) => !options.some((option) => option.label === label))) throw new Error('所选选项已失效，请重新选择。')
    if (question.multi_select !== true && selected.length > 1) throw new Error('这道题只能选择一项。')
    const custom = answer.custom?.trim()
    if (question.multi_select !== true && selected.length > 0 && custom) throw new Error('单选题不能同时选择选项和填写其他内容。')
    const normalized: UserQuestionAnswer = { id: answer.id, selected, ...(custom ? { custom } : {}) }
    pending.settled = true
    this.pending.delete(cardId)
    pending.card = { ...pending.card, state: selected.length === 0 && !custom ? 'skipped' : 'answered', answers: [normalized] }
    this.emit({ type: 'user_question', card: structuredClone(pending.card) })
    pending.resolve([normalized])
  }

  close(reason = '问题已关闭，请重新发起。') {
    if (this.closed) return
    this.closed = true
    this.signal.removeEventListener('abort', this.abortListener)
    for (const [id, pending] of this.pending) {
      if (pending.settled) continue
      pending.settled = true
      pending.card = { ...pending.card, state: 'cancelled' }
      try { this.emit({ type: 'user_question', card: structuredClone(pending.card) }) }
      catch { /* Keep rejecting waiters even if the renderer event could not be emitted. */ }
      pending.reject(new Error(reason))
      this.pending.delete(id)
    }
    this.pending.clear()
  }
}

const askUserQuestionDescription = [
  '向用户提一个需要选择或补充的问题，并等待用户回答后再继续。',
  '一次只允许问一个问题：questions 必须只包含一项，不要一次抛出多个问题。',
  'description 可选，用一句话说明为什么问这个；options 提供 2–8 个互不重复、可直接选择的选项，每个有 label 和可选 description；界面会自动提供“其他”输入和“跳过”，不要额外添加“其他”选项。',
  '需要用户自由填写时可以不传 options。返回 { answers: [{ id, selected, custom? }] }；selected 为空且没有 custom 表示用户跳过，不要替用户编造答案。',
].join(' ')

/** The customer-facing desktop MCP tool. */
export function createAskUserQuestionTool(ask: (input: AskUserQuestionInput) => Promise<UserQuestionAnswer[]>, emit: Emit) {
  return tool('ask_user_question', askUserQuestionDescription, askUserQuestionInputSchema.shape, async (raw) => {
    let input: AskUserQuestionInput
    try {
      input = askUserQuestionInputSchema.parse(raw)
    } catch (error) {
      return { content: [{ type: 'text' as const, text: JSON.stringify({ error: error instanceof Error ? error.message : '问题参数无效。' }) }], isError: true }
    }
    const call_id = randomUUID()
    emit({ type: 'tool_start', call_id, tool: 'ask_user_question', input })
    try {
      const answers = await ask(input)
      const result = { answers }
      emit({ type: 'tool_result', call_id, tool: 'ask_user_question', input, result, ok: true })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
    } catch (error) {
      const message = error instanceof Error ? error.message : '提问未完成。'
      const result = { error: { code: 'QUESTION_CANCELLED', message } }
      emit({ type: 'tool_result', call_id, tool: 'ask_user_question', input, result, ok: false })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: true }
    }
  })
}
