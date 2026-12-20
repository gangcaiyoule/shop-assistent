import { createHash } from 'node:crypto'
import { readWorkbook, type WorkbookReader } from './data/workbook-reader.mjs'
import { matchesFilters } from './sheet-filters.js'
import type { SheetPage, SheetRef, WorkbookStore, WorkbookSummary } from './data-contract.js'
import type { ResolvedAttachment } from './attachment-store.mjs'

export type AttachmentWorkbook = { summary: WorkbookSummary; store: WorkbookStore }

/** Parse with the same Excel reader as the data workspace, without publishing an import. */
export async function readAttachmentWorkbook(bytes: Buffer, input: { id: string; name: string; createdAt: string; headerRows?: Record<string, number> }): Promise<AttachmentWorkbook> {
  const reader = await readWorkbook(bytes)
  const summary: WorkbookSummary = {
    fileId: input.id, fileName: input.name, importedAt: input.createdAt,
    revision: createHash('sha256').update(bytes).digest('hex'),
    sheets: [...reader.values()].map((sheet) => sheet.summary(input.headerRows?.[sheet.sheetId] ?? sheet.suggestedHeaderRow)),
  }
  return { summary, store: attachmentWorkbookStore(summary, reader) }
}

function attachmentWorkbookStore(summary: WorkbookSummary, reader: WorkbookReader): WorkbookStore {
  function selected(input: SheetRef) {
    const sheet = input.fileId === summary.fileId ? reader.get(input.sheetId) : undefined
    if (!sheet) throw new Error('这份 Excel 附件没有该工作表，请使用 list_attachments 查看 sheetId。')
    const header = summary.sheets.find((entry) => entry.sheetId === input.sheetId)!.headerRow
    return { sheet, header }
  }
  const readOnly = async (): Promise<never> => { throw new Error('聊天附件仅供读取；需要编辑或导入经营数据时，请通过经营数据页面操作。') }
  return {
    listWorkbooks: async () => [structuredClone(summary)],
    saveSheet: readOnly, pickWorkbook: readOnly, previewSheet: readOnly, commitImport: readOnly, discardPreview: readOnly,
    readRange: async (input) => {
      const { sheet, header } = selected(input)
      return { ...sheet.range(header, input.range), revision: summary.revision }
    },
    readSheetPage: async (input): Promise<SheetPage> => {
      const { sheet, header } = selected(input)
      if (!input.filters?.length && !input.includeSummary) return { ...sheet.page(header, input.offset, input.limit), revision: summary.revision }
      const info = sheet.summary(header)
      if (info.rowCount > 50_000) throw new Error('Excel 附件超过 50,000 行，请使用脚本读取真实文件路径并缩小分析范围。')
      const rows = []
      for (let offset = 0; offset < info.rowCount; offset += 200) rows.push(...sheet.page(header, offset, 200).rows)
      const page = sheet.page(header, 0, 1)
      const filtered = rows.filter((row) => matchesFilters(row, input.filters))
      const totals: Record<string, number> = {}
      const choices: NonNullable<SheetPage['choices']> = {}
      for (const column of page.columns) {
        choices[column.id] = [...new Set(rows.map((row) => row.values[column.id]))].slice(0, 500)
        if (column.kind === 'number') totals[column.id] = filtered.reduce((sum, row) => sum + (typeof row.values[column.id] === 'number' ? row.values[column.id] as number : 0), 0)
      }
      return { ...page, rows: filtered.slice(input.offset, input.offset + input.limit), matchedRows: filtered.length, totals, choices, revision: summary.revision }
    },
  }
}

/** Exposes the imported workbooks selected by the caller together with current conversation attachments. */
export function combineWorkbookStores(imported: WorkbookStore | undefined, workbookIds: string[], attachments: AttachmentWorkbook[]): WorkbookStore {
  const allowed = new Set(workbookIds)
  const attached = new Map(attachments.map((entry) => [entry.summary.fileId, entry]))
  const readOnly = async (): Promise<never> => { throw new Error('Agent 数据工具仅供读取。') }
  function route(fileId: string) {
    const local = attached.get(fileId)
    if (local) return local.store
    if (allowed.has(fileId) && imported) return imported
    throw new Error('这份工作簿未关联当前会话，请先添加附件或数据引用。')
  }
  return {
    listWorkbooks: async () => [...(imported ? (await imported.listWorkbooks()).filter((entry) => allowed.has(entry.fileId) && !attached.has(entry.fileId)) : []), ...attachments.map(({ summary }) => structuredClone(summary))],
    saveSheet: readOnly, pickWorkbook: readOnly, previewSheet: readOnly, commitImport: readOnly, discardPreview: readOnly,
    readSheetPage: (input) => route(input.fileId).readSheetPage(input), readRange: (input) => route(input.fileId).readRange(input),
  }
}

export function createAvailableWorkbookStore(imported: WorkbookStore | undefined, attachments: ResolvedAttachment[], workbookIds: string[]): WorkbookStore {
  return combineWorkbookStores(imported, workbookIds, attachments.flatMap((attachment) => attachment.workbook ? [attachment.workbook] : []))
}
