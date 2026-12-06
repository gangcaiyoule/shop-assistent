import { createHash } from 'node:crypto'
import type { AttachmentRecord } from './attachment-contract.js'
import type { Conversation, ConversationResources } from './chat-contract.js'
import { appendReference, referenceKey, type ChatSendOptions, type ContextReference } from './context-contract.js'
import type { DataContext, WorkbookSummary } from './data-contract.js'

const sources = (reference: ContextReference) => reference.kind === 'table' ? [reference.context.fileId] : reference.sources.map((source) => source.fileId)

/** A composer describes this message; accepted resources belong to its conversation. */
export function conversationResources(conversation: Pick<Conversation, 'resources' | 'turns'>, options?: ChatSendOptions, context?: DataContext, records: AttachmentRecord[] = []): ConversationResources {
  const workbookIds = new Set(conversation.resources?.workbookIds ?? [])
  const attachmentIds = new Set(conversation.resources?.attachmentIds ?? [])
  let references = [...(conversation.resources?.references ?? [])]
  function accept(options?: ChatSendOptions, context?: DataContext, records: AttachmentRecord[] = []) {
    for (const id of options?.workbookIds ?? []) workbookIds.add(id)
    if (context) workbookIds.add(context.fileId)
    for (const reference of options?.references ?? []) {
      for (const id of sources(reference)) workbookIds.add(id)
      references = appendReference(references.filter((entry) => entry.id !== reference.id), structuredClone(reference))
    }
    if (context) {
      const legacy: ContextReference = { id: '', kind: 'table', context: structuredClone(context), revision: context.revision }
      legacy.id = 'legacy-' + createHash('sha256').update(referenceKey(legacy)).digest('hex').slice(0, 32)
      references = appendReference(references, legacy)
    }
    for (const id of options?.attachmentIds ?? []) attachmentIds.add(id)
    for (const record of records) {
      attachmentIds.add(record.id)
      if (record.workbook) workbookIds.add(record.workbook.fileId)
    }
  }
  if (!conversation.resources) for (const turn of conversation.turns) {
    accept(turn.options, turn.context, turn.attachments)
    for (const message of turn.steering ?? []) if (message.status === 'received') accept({ references: message.references })
  }
  accept(options, context, records)
  if (workbookIds.size > 128 || attachmentIds.size > 128) throw new Error('这段对话关联的文件已达上限，请新建对话继续。')
  return { workbookIds: [...workbookIds], attachmentIds: [...attachmentIds], references: references.slice(-64) }
}

/** Current selections may change without withdrawing earlier accepted files or changing tool names. */
export function conversationPolicy(resources: ConversationResources, summaries: WorkbookSummary[], webEnabled: boolean) {
  return createHash('sha256').update(JSON.stringify({
    version: 2,
    attachments: resources.attachmentIds.slice().sort(),
    workbooks: summaries.map(({ fileId, revision }) => [fileId, revision ?? '']).sort(([a], [b]) => a.localeCompare(b)),
    webEnabled,
  })).digest('hex')
}

/** Restore recent image evidence only when the SDK transcript cannot be continued. */
export function replayImageIds(conversation: Pick<Conversation, 'turns'>, current: AttachmentRecord[], maxBytes = 20 * 1024 * 1024) {
  const ids = new Set(current.map((record) => record.id))
  let remaining = maxBytes - current.reduce((size, record) => size + (record.kind === 'image' ? record.size : 0), 0)
  if (current.length >= 12 || remaining <= 0) return []
  const selected: string[] = []
  for (const turn of [...conversation.turns].reverse()) {
    for (const record of [...(turn.attachments ?? [])].reverse()) {
      if (record.kind !== 'image' || ids.has(record.id) || record.size > remaining) continue
      ids.add(record.id)
      selected.push(record.id)
      remaining -= record.size
      if (selected.length >= Math.min(4, 12 - current.length)) return selected.reverse()
    }
  }
  return selected.reverse()
}
