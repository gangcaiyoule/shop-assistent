import { createHash } from 'node:crypto'
import type { AttachmentRecord } from './attachment-contract.js'
import { appendReference, referenceKey, type ChatSendOptions, type ContextReference } from './context-contract.js'
import type { DataContext, WorkbookStore } from './data-contract.js'
import type { Turn } from './protocol.js'

/** Validate scope before persisting a turn or starting any model subprocess. */
export async function prepareReferences(store: WorkbookStore, references: ContextReference[], legacy?: DataContext, refresh = false) {
  let selected = references
  if (legacy && !selected.some((reference) => reference.kind === 'table' && reference.context.fileId === legacy.fileId && reference.context.sheetId === legacy.sheetId && reference.context.range === legacy.range)) {
    selected = appendReference(selected, { id: 'current-selection', kind: 'table', context: legacy, revision: legacy.revision })
  }
  if (!selected.length) return []
  const workbooks = await store.listWorkbooks()
  return Promise.all(selected.map(async (reference): Promise<ContextReference> => {
    const sources = reference.kind === 'table' ? [reference.context] : reference.sources
    for (const source of sources) {
      const workbook = workbooks.find((item) => item.fileId === source.fileId)
      if (!workbook?.sheets.some((sheet) => sheet.sheetId === source.sheetId)) throw new Error('引用的工作簿或工作表已不可用，请重新选择。')
      if (reference.kind === 'table') {
        const expected = reference.revision ?? reference.context.revision
        if (!refresh && expected && expected !== workbook.revision) throw new Error('引用的数据已修改，请重新选择后提问。')
        return { ...reference, revision: workbook.revision, context: { ...reference.context, revision: workbook.revision } }
      }
    }
    return reference
  }))
}

/** An SDK session can only be resumed with the same explicitly authorized inputs and tools. */
export function inputSignature(context: DataContext | undefined, options: ChatSendOptions | undefined, attachments: AttachmentRecord[] = []) {
  const legacy = context ? [{ id: 'current-selection', kind: 'table' as const, context, revision: context.revision }] : []
  const references = options?.references ?? legacy
  return createHash('sha256').update(JSON.stringify({
    references: references.map(referenceKey).sort(),
    attachments: (options?.attachmentIds ?? attachments.map(({ id }) => id)).slice().sort(),
    webEnabled: options?.webEnabled !== false,
  })).digest('hex')
}

export function completeInterruptedTools(turn: Turn) {
  for (const tool of turn.tools) if (tool.result === undefined) {
    tool.ok = false
    tool.result = { error: '调用已中断。' }
  }
}

export function taskToolFailure(turn: Turn) {
  const completed = turn.tools.filter((tool) => tool.ok !== undefined)
  return completed.length && completed.every((tool) => tool.ok === false)
    ? '本次工具调用均失败，请查看执行记录后重试。'
    : undefined
}
