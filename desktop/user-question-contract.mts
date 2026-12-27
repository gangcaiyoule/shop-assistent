import { z } from 'zod'

export const userQuestionOptionSchema = z.object({
  label: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(300).optional(),
}).strict()

export const userQuestionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  question: z.string().trim().min(1).max(500),
  header: z.string().trim().min(1).max(40).optional(),
  description: z.string().trim().min(1).max(300).optional(),
  options: z.array(userQuestionOptionSchema).min(2).max(8).optional(),
  multi_select: z.boolean().optional(),
}).strict()

/** Lantern 第一版一次只问一个问题，后续需要时可扩展为多题分页。 */
export const askUserQuestionInputSchema = z.object({
  questions: z.array(userQuestionSchema).length(1),
}).strict()

export const userQuestionAnswerSchema = z.object({
  id: z.string().trim().min(1).max(80),
  selected: z.array(z.string().trim().min(1).max(160)).max(8),
  custom: z.string().trim().max(500).optional(),
}).strict()

export const userQuestionAnswerCommandSchema = z.object({
  runId: z.uuid(),
  cardId: z.uuid(),
  answers: z.array(userQuestionAnswerSchema).length(1),
}).strict()

export type UserQuestion = z.infer<typeof userQuestionSchema>
export type AskUserQuestionInput = z.infer<typeof askUserQuestionInputSchema>
export type UserQuestionAnswer = z.infer<typeof userQuestionAnswerSchema>
export type UserQuestionAnswerCommand = z.infer<typeof userQuestionAnswerCommandSchema>

export type UserQuestionCardState = 'waiting' | 'answered' | 'skipped' | 'cancelled'

export type UserQuestionCard = {
  id: string
  state: UserQuestionCardState
  questions: UserQuestion[]
  answers?: UserQuestionAnswer[]
}
