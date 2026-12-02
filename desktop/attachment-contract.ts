import { z } from 'zod'
import type { ImportPreview, SheetImportOptions, WorkbookSummary } from './data-contract.js'

export type AttachmentInput = { name: string; mimeType: string; data: string }
export type AttachmentRecord = {
  id: string
  name: string
  mimeType: string
  size: number
  kind: 'image' | 'workbook'
  status: 'ready' | 'needs_confirmation'
  createdAt: string
  preview?: ImportPreview
  workbook?: WorkbookSummary
  sheetCount?: number
}

export type DesktopAttachments = {
  add(input: AttachmentInput): Promise<AttachmentRecord>
  pick(): Promise<AttachmentRecord[]>
  confirmWorkbook(id: string, sheets: SheetImportOptions[]): Promise<AttachmentRecord>
  remove(id: string): Promise<void>
  preview(id: string): Promise<string | null>
  save(id: string): Promise<boolean>
  copyImage(id: string): Promise<void>
}

export const attachmentInputSchema = z.object({
  name: z.string().min(1).max(255), mimeType: z.string().max(128), data: z.string().min(1).max(45_000_000),
})

const sheetOptionsSchema = z.object({ sheetId: z.string().min(1).max(128), headerRow: z.int().min(1).max(1_048_576) })
export const attachmentCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('add'), input: attachmentInputSchema }),
  z.object({ method: z.literal('pick') }),
  z.object({ method: z.literal('confirmWorkbook'), id: z.uuid(), sheets: z.array(sheetOptionsSchema).min(1).max(256) }),
  z.object({ method: z.literal('remove'), id: z.uuid() }),
  z.object({ method: z.literal('preview'), id: z.uuid() }),
  z.object({ method: z.literal('save'), id: z.uuid() }),
  z.object({ method: z.literal('copyImage'), id: z.uuid() }),
])

// Only the trusted main process can supply a filesystem path after the native picker.
export type AttachmentCommand = Exclude<z.infer<typeof attachmentCommandSchema>, { method: 'pick' }>
  | { method: 'addFile'; path: string }
  | { method: 'get'; id: string }
export type AttachmentOutput = AttachmentRecord | AttachmentRecord[] | string | boolean | null | undefined
