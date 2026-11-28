import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { z } from 'zod'
import type {
  SaveSheetInput,
  CommitImportInput,
  DataErrorCode,
  ImportPreview,
  PreviewRef,
  PreviewSheetInput,
  RangeRef,
  SheetPageInput,
  SheetRef,
  WorkbookStore,
  WorkbookSummary,
} from '../data-contract.js'
import { readWorkbook, WorkbookError, type WorkbookReader } from './workbook-reader.mjs'

import { matchesFilters } from '../sheet-filters.js'
import { editedWorkbook } from './workbook-edit.mjs'

const revisionOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export { WorkbookError }

const MAX_INPUT_BYTES = 32 * 1024 * 1024
const MAX_OPEN_PREVIEWS = 3
const MAX_CACHED_IMPORTS = 2
const PREVIEW_ROWS = 8

const fileIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const manifestSchema = z.object({
  fileId: z.string().regex(fileIdPattern),
  fileName: z.string().min(1),
  importedAt: z.iso.datetime(),
  sheets: z.array(z.object({
    sheetId: z.string().min(1),
    name: z.string().min(1),
    headerRow: z.int().positive(),
    rowCount: z.int().nonnegative(),
    columnCount: z.int().nonnegative(),
  })).min(1),
})

type WorkbookSnapshot = {
  bytes: Buffer
  workbook: WorkbookReader
}

type PendingImport = WorkbookSnapshot & {
  fileName: string
  saving: boolean
}

type SavedImport = {
  summary: WorkbookSummary
  workbook: WorkbookReader
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function requireSheet(workbook: WorkbookReader, sheetId: string) {
  const sheet = workbook.get(sheetId)
  if (!sheet) throw new WorkbookError('NOT_FOUND', '找不到这张工作表。')
  return sheet
}

async function loadSnapshot(filePath: string, code: DataErrorCode): Promise<WorkbookSnapshot> {
  try {
    const file = await open(filePath, 'r')
    let bytes: Buffer
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INPUT_BYTES) {
        throw new WorkbookError(code, '请选择非空且不超过 32 MB 的 Excel 工作簿。')
      }
      // Read at most one byte beyond the observed size so a file growing during the read stays bounded.
      const buffer = Buffer.allocUnsafe(stat.size + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      if (offset !== stat.size) throw new WorkbookError(code, '文件在读取时发生了变化，请重新选择。')
      bytes = buffer.subarray(0, offset)
    } finally {
      await file.close()
    }
    return { bytes, workbook: await readWorkbook(bytes) }
  } catch (error) {
    if (error instanceof WorkbookError) throw error
    const message = code === 'INVALID_FILE'
      ? '无法打开这个 Excel 文件，请确认它是有效的 .xlsx 工作簿。'
      : '无法读取本机保存的工作簿。'
    throw new WorkbookError(code, message, error)
  }
}

class LocalWorkbookStore implements WorkbookStore {
  private readonly root: string
  private readonly saving = new Set<string>()
  private readonly previews = new Map<string, PendingImport>()
  private readonly opened = new Map<string, Promise<SavedImport>>()

  constructor(profile: string) {
    this.root = resolve(profile, 'workbooks')
  }

  async pickWorkbook(filePath: string): Promise<ImportPreview> {
    if (extname(filePath).toLowerCase() !== '.xlsx') {
      throw new WorkbookError('INVALID_FILE', '请选择 .xlsx 文件。')
    }
    const { bytes, workbook } = await loadSnapshot(filePath, 'INVALID_FILE')
    const fileName = basename(filePath)
    const previewId = randomUUID()
    if (this.previews.size >= MAX_OPEN_PREVIEWS) {
      const older = [...this.previews.entries()].find(([, pending]) => !pending.saving)
      if (!older) throw new WorkbookError('WRITE_FAILED', '正在保存其他工作簿，请稍后重试。')
      this.previews.delete(older[0])
    }
    this.previews.set(previewId, { bytes, workbook, fileName, saving: false })
    return {
      previewId,
      fileName,
      sizeBytes: bytes.length,
      sheets: Array.from(workbook.values(), (sheet) => sheet.summary()),
    }
  }

  async previewSheet({ previewId, sheetId, headerRow }: PreviewSheetInput) {
    const preview = this.requirePreview(previewId)
    return requireSheet(preview.workbook, sheetId).page(headerRow, 0, PREVIEW_ROWS)
  }

  async discardPreview({ previewId }: PreviewRef) {
    if (!this.previews.get(previewId)?.saving) this.previews.delete(previewId)
    return null
  }

  async commitImport(input: CommitImportInput): Promise<WorkbookSummary> {
    const pending = this.requirePreview(input.previewId)
    if (pending.saving) throw new WorkbookError('WRITE_FAILED', '这份工作簿正在保存。')
    const selectedIds = input.sheets.map(({ sheetId }) => sheetId)
    if (!selectedIds.length || new Set(selectedIds).size !== selectedIds.length) {
      throw new WorkbookError('INVALID_RANGE', '请至少选择一张工作表，每张只需选择一次。')
    }
    const summary: WorkbookSummary = {
      fileId: randomUUID(),
      fileName: pending.fileName,
      importedAt: new Date().toISOString(),
      revision: revisionOf(pending.bytes),
      sheets: input.sheets.map(({ sheetId, headerRow }) => requireSheet(pending.workbook, sheetId).summary(headerRow)),
    }
    pending.saving = true
    try {
      await this.publish(summary, pending.bytes)
      this.previews.delete(input.previewId)
      this.cache(summary.fileId, Promise.resolve({ summary, workbook: pending.workbook }))
      return summary
    } finally {
      pending.saving = false
    }
  }

  async listWorkbooks(): Promise<WorkbookSummary[]> {
    try {
      const directories = await readdir(this.root, { withFileTypes: true })
      const imported = directories.filter((entry) => entry.isDirectory() && fileIdPattern.test(entry.name))
      const summaries = await Promise.all(imported.map(async ({ name }) => {
        try {
          return await this.readManifest(name)
        } catch (error) {
          if (error instanceof WorkbookError && error.code === 'NOT_FOUND') return null
          throw error
        }
      }))
      return summaries.filter((summary) => summary !== null)
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt) || b.fileId.localeCompare(a.fileId))
    } catch (error) {
      if (isMissing(error)) return []
      if (error instanceof WorkbookError) throw error
      throw new WorkbookError('READ_FAILED', '无法读取本机的工作簿列表。', error)
    }
  }

  async readSheetPage(input: SheetPageInput) {
    const { sheet, headerRow } = await this.openSheet(input)
    const { summary } = await this.openImported(input.fileId)
    if (!input.includeSummary && !input.filters?.length) return { ...sheet.page(headerRow, input.offset, input.limit), revision: summary.revision }
    if (sheet.summary(headerRow).rowCount > 50_000) {
      if (input.filters?.length) throw new WorkbookError('INVALID_RANGE', '筛选暂支持不超过 50,000 行的工作表。')
      return { ...sheet.page(headerRow, input.offset, input.limit), revision: summary.revision }
    }
    const all = []
    const count = sheet.summary(headerRow).rowCount
    for (let offset = 0; offset < count; offset += 200) all.push(...sheet.page(headerRow, offset, 200).rows)
    const filtered = all.filter((row) => matchesFilters(row, input.filters))
    const page = sheet.page(headerRow, 0, 1)
    const totals: Record<string, number> = {}
    const choices: NonNullable<typeof page.choices> = {}
    for (const column of page.columns) {
      choices[column.id] = [...new Set(all.map((row) => row.values[column.id]))].slice(0, 500)
      if (column.kind === 'number') totals[column.id] = filtered.reduce((total, row) => total + (typeof row.values[column.id] === 'number' ? row.values[column.id] as number : 0), 0)
    }
    return { ...page, rows: filtered.slice(input.offset, input.offset + input.limit), matchedRows: filtered.length, totals, choices, revision: summary.revision }
  }

  async readRange(input: RangeRef) {
    const { sheet, headerRow } = await this.openSheet(input)
    return { ...sheet.range(headerRow, input.range), revision: (await this.openImported(input.fileId)).summary.revision }
  }

  async saveSheet(input: SaveSheetInput): Promise<WorkbookSummary> {
    if (this.saving.has(input.fileId)) throw new WorkbookError('WRITE_FAILED', '工作簿正在保存，请稍后重试。')
    this.saving.add(input.fileId)
    let temporary: string | undefined
    try {
      const { summary } = await this.openImported(input.fileId)
      const sheet = summary.sheets.find((entry) => entry.sheetId === input.sheetId)
      if (!sheet) throw new WorkbookError('NOT_FOUND', '找不到这张工作表。')
      const directory = join(this.root, input.fileId)
      const path = join(directory, 'workbook.xlsx')
      const bytes = await readFile(path)
      if (revisionOf(bytes) !== input.revision) throw new WorkbookError('WRITE_FAILED', '数据已发生变化，请刷新表格后重新编辑。')
      const edited = await editedWorkbook(bytes, sheet, input)
      const workbook = await readWorkbook(edited)
      // Preserve the import bytes once; all future saves only replace the working copy.
      const backup = join(directory, randomUUID() + '.backup.tmp')
      try {
        await writeFile(backup, bytes, { flag: 'wx' })
        try { await link(backup, join(directory, 'original.xlsx')) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      } finally { await rm(backup, { force: true }).catch(() => undefined) }
      temporary = join(directory, randomUUID() + '.tmp')
      await writeFile(temporary, edited, { flag: 'wx' })
      await rename(temporary, path)
      temporary = undefined
      const updated = { ...summary, revision: revisionOf(edited), sheets: summary.sheets.map((entry) => requireSheet(workbook, entry.sheetId).summary(entry.headerRow)) }
      this.cache(input.fileId, Promise.resolve({ summary: updated, workbook }))
      return updated
    } catch (error) {
      if (error instanceof WorkbookError) throw error
      throw new WorkbookError('WRITE_FAILED', '保存失败，修改仍保留在编辑区，请重试。', error)
    } finally {
      this.saving.delete(input.fileId)
      if (temporary) await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  private requirePreview(previewId: string) {
    const preview = this.previews.get(previewId)
    if (!preview) throw new WorkbookError('PREVIEW_EXPIRED', '预览已失效，请重新选择文件。')
    return preview
  }

  private async publish(summary: WorkbookSummary, bytes: Buffer) {
    const stagingDirectory = join(this.root, '.' + summary.fileId + '.pending')
    const stagedWorkbook = join(stagingDirectory, 'workbook.xlsx')
    const stagedManifest = join(stagingDirectory, 'manifest.json')
    let created = false
    try {
      await mkdir(this.root, { recursive: true })
      await mkdir(stagingDirectory)
      created = true
      await writeFile(stagedWorkbook, bytes, { flag: 'wx' })
      await writeFile(stagedManifest, JSON.stringify(summary), { encoding: 'utf8', flag: 'wx' })
      // The list only reads published directories. Rename exposes the file and index together.
      await rename(stagingDirectory, join(this.root, summary.fileId))
    } catch (error) {
      if (created) {
        await Promise.allSettled([rm(stagedWorkbook, { force: true }), rm(stagedManifest, { force: true })])
        await rmdir(stagingDirectory).catch(() => undefined)
      }
      throw new WorkbookError('WRITE_FAILED', '保存工作簿失败，请检查本机存储空间和权限。', error)
    }
  }

  private async readManifest(fileId: string): Promise<WorkbookSummary> {
    try {
      const source = await readFile(join(this.root, fileId, 'manifest.json'), 'utf8')
      const summary = manifestSchema.parse(JSON.parse(source))
      if (summary.fileId !== fileId) throw new Error('Workbook manifest ID mismatch')
      return { ...summary, revision: revisionOf(await readFile(join(this.root, fileId, 'workbook.xlsx'))) }
    } catch (error) {
      if (isMissing(error)) throw new WorkbookError('NOT_FOUND', '找不到这份已导入的工作簿。', error)
      throw new WorkbookError('READ_FAILED', '无法读取工作簿的导入记录。', error)
    }
  }

  private cache(fileId: string, pending: Promise<SavedImport>) {
    this.opened.delete(fileId)
    this.opened.set(fileId, pending)
    if (this.opened.size > MAX_CACHED_IMPORTS) {
      const oldest = this.opened.keys().next().value
      if (oldest) this.opened.delete(oldest)
    }
  }

  private async loadImported(fileId: string): Promise<SavedImport> {
    const summary = await this.readManifest(fileId)
    const { workbook } = await loadSnapshot(join(this.root, fileId, 'workbook.xlsx'), 'READ_FAILED')
    return { summary: { ...summary, sheets: summary.sheets.map((sheet) => requireSheet(workbook, sheet.sheetId).summary(sheet.headerRow)) }, workbook }
  }

  private async openImported(fileId: string) {
    if (!fileIdPattern.test(fileId)) throw new WorkbookError('NOT_FOUND', '找不到这份已导入的工作簿。')
    const pending = this.opened.get(fileId) ?? this.loadImported(fileId)
    this.cache(fileId, pending)
    try {
      return await pending
    } catch (error) {
      if (this.opened.get(fileId) === pending) this.opened.delete(fileId)
      throw error
    }
  }

  private async openSheet({ fileId, sheetId }: SheetRef) {
    const { summary, workbook } = await this.openImported(fileId)
    const selected = summary.sheets.find((sheet) => sheet.sheetId === sheetId)
    if (!selected) throw new WorkbookError('NOT_FOUND', '这张工作表没有被导入。')
    return { sheet: requireSheet(workbook, sheetId), headerRow: selected.headerRow }
  }
}

export function createWorkbookStore(profile: string): WorkbookStore {
  return new LocalWorkbookStore(profile)
}
