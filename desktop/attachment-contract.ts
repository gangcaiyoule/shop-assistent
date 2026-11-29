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
}

export type DesktopAttachments = {
  add(input: AttachmentInput): Promise<AttachmentRecord>
  pick(): Promise<AttachmentRecord[]>
  confirmWorkbook(id: string, sheets: SheetImportOptions[]): Promise<AttachmentRecord>
  remove(id: string): Promise<void>
  preview(id: string): Promise<string | null>
}

export const attachmentInputSchema = z.object({
  name: z.string().min(1).max(255), mimeType: z.string().max(128), data: z.string().min(1).max(45_000_000),
})
