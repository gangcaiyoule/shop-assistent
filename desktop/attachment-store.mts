import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { z } from 'zod'
import { attachmentInputSchema, type AttachmentInput, type AttachmentRecord } from './attachment-contract.js'
import type { SheetImportOptions, WorkbookStore } from './data-contract.js'
import { readAttachmentWorkbook, type AttachmentWorkbook } from './attachment-workbook.mjs'

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_WORKBOOK_BYTES = 32 * 1024 * 1024
export const MAX_ATTACHMENTS = 12
const MAX_MESSAGE_IMAGE_BYTES = 20 * 1024 * 1024
const uuid = z.uuid()
const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
type ImageMimeType = typeof imageTypes[number]

export type ResolvedAttachment = {
  record: AttachmentRecord
  path: string
  image?: { mimeType: ImageMimeType; data: string }
  workbook?: AttachmentWorkbook
}

const sheetSchema = z.object({
  sheetId: z.string().min(1), name: z.string(), headerRow: z.int().positive(),
  rowCount: z.int().nonnegative(), columnCount: z.int().nonnegative(),
})
const recordSchema = z.object({
  id: uuid, name: z.string().min(1).max(255), mimeType: z.string().max(128), size: z.int().positive(),
  kind: z.enum(['image', 'workbook']), status: z.enum(['ready', 'needs_confirmation']), createdAt: z.iso.datetime(),
  preview: z.object({ previewId: z.string(), fileName: z.string(), sizeBytes: z.number(), sheets: z.array(sheetSchema) }).optional(),
  workbook: z.object({ fileId: uuid, fileName: z.string(), importedAt: z.string(), revision: z.string().optional(), sheets: z.array(sheetSchema) }).optional(),
  storedName: z.string().min(1).max(255),
  sheetCount: z.int().nonnegative().optional(),
})
type StoredAttachment = z.infer<typeof recordSchema>

function safeName(raw: string) {
  let name = basename(raw.replaceAll('\\', '/')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/g, '')
  if (!name || /^\.+$/.test(name)) name = 'attachment'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name
  if (name.length > 200) name = name.slice(0, 180) + extname(name).slice(0, 20)
  return name
}

function classify(name: string, bytes: Buffer, suppliedMime: string) {
  const extension = extname(name).toLowerCase()
  if (extension === '.xlsx') {
    if (bytes.length > MAX_WORKBOOK_BYTES) throw new Error('Excel 文件不能超过 32 MB。')
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('这个文件不是有效的 .xlsx 工作簿。')
    return { kind: 'workbook' as const, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
  }
  if (extension === '.xls' || extension === '.csv') throw new Error('聊天附件目前支持 .xlsx 工作簿，请先将这个文件另存为 .xlsx。')
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('单张图片不能超过 5 MB。')
  let mimeType: ImageMimeType | undefined
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mimeType = 'image/png'
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mimeType = 'image/jpeg'
  else if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) mimeType = 'image/gif'
  else if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') mimeType = 'image/webp'
  const expectedExtensions: Record<ImageMimeType, string[]> = {
    'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/gif': ['.gif'], 'image/webp': ['.webp'],
  }
  if (!mimeType || !expectedExtensions[mimeType].includes(extension)
    || (suppliedMime && suppliedMime !== 'application/octet-stream' && suppliedMime !== mimeType)) {
    throw new Error('请选择 PNG、JPEG、WebP、GIF 图片或 .xlsx 工作簿，文件内容需要与类型一致。')
  }
  return { kind: 'image' as const, mimeType }
}

function decode(input: AttachmentInput) {
  const checked = attachmentInputSchema.parse(input)
  const limit = extname(checked.name).toLowerCase() === '.xlsx' ? MAX_WORKBOOK_BYTES : MAX_IMAGE_BYTES
  if (checked.data.length > Math.ceil(limit / 3) * 4) throw new Error(limit === MAX_IMAGE_BYTES ? '单张图片不能超过 5 MB。' : 'Excel 文件不能超过 32 MB。')
  if (checked.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(checked.data)) {
    throw new Error('附件编码无效，请重新选择文件。')
  }
  const bytes = Buffer.from(checked.data, 'base64')
  if (!bytes.length) throw new Error('附件为空，请重新选择。')
  if (bytes.length > limit) throw new Error(limit === MAX_IMAGE_BYTES ? '单张图片不能超过 5 MB。' : 'Excel 文件不能超过 32 MB。')
  if (bytes.toString('base64') !== checked.data) throw new Error('附件编码无效，请重新选择文件。')
  return bytes
}

async function boundedRead(path: string, maxBytes: number) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw new Error('附件为空或超过大小限制。')
    const bytes = Buffer.allocUnsafe(stat.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw new Error('附件在读取时发生变化，请重新选择。')
    return bytes.subarray(0, offset)
  } finally { await file.close() }
}

function publicRecord(stored: StoredAttachment): AttachmentRecord {
  const { storedName: _storedName, ...record } = stored
  if (record.preview === undefined) delete record.preview
  if (record.workbook === undefined) delete record.workbook
  return structuredClone(record)
}

function missingFile(error: unknown): boolean {
  let current = error
  for (let depth = 0; current && typeof current === 'object' && depth < 4; depth++) {
    if ('code' in current && current.code === 'ENOENT') return true
    current = 'cause' in current ? current.cause : undefined
  }
  return false
}

export function createAttachmentStore(profile: string, _workbooks?: WorkbookStore) {
  const root = resolve(profile, 'attachments')
  let queue = Promise.resolve()
  const parsed = new Map<string, { bytes: Buffer; headers: string; workbook: AttachmentWorkbook }>()
  async function workbookFor(stored: StoredAttachment, bytes?: Buffer) {
    const data = bytes ?? await boundedRead(join(directory(stored.id), stored.storedName), MAX_WORKBOOK_BYTES)
    const headerRows = stored.workbook ? Object.fromEntries(stored.workbook.sheets.map(({ sheetId, headerRow }) => [sheetId, headerRow])) : undefined
    const headers = JSON.stringify(headerRows ?? {})
    const cached = parsed.get(stored.id)
    if (cached?.headers === headers && cached.bytes.equals(data)) return cached.workbook
    const workbook = await readAttachmentWorkbook(data, { ...stored, headerRows })
    parsed.delete(stored.id)
    parsed.set(stored.id, { bytes: data, headers, workbook })
    while (parsed.size > 2) parsed.delete(parsed.keys().next().value!)
    return workbook
  }
  async function ready(stored: StoredAttachment) {
    if (stored.kind === 'image') return stored
    const workbook = await workbookFor(stored)
    // Legacy pending attachments also become readable without importing into the data workspace.
    return { ...stored, status: 'ready' as const, preview: undefined, sheetCount: workbook.summary.sheets.length }
  }
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const pending = queue.then(operation)
    queue = pending.then(() => {}, () => {})
    return pending
  }
  const directory = (id: string) => join(root, uuid.parse(id))
  async function read(id: string): Promise<StoredAttachment> {
    try {
      const stored = recordSchema.parse(JSON.parse(await readFile(join(directory(id), 'record.json'), 'utf8')))
      if (stored.id !== id || safeName(stored.storedName) !== stored.storedName) throw new Error('Invalid attachment record')
      return stored
    } catch (error) {
      if (error instanceof z.ZodError) throw new Error('附件记录无效，请移除后重新上传。')
      throw new Error('找不到这份附件，请重新选择文件。', { cause: error })
    }
  }
  async function persist(stored: StoredAttachment) {
    const target = directory(stored.id)
    const temp = join(target, `record-${randomUUID()}.tmp`)
    await writeFile(temp, JSON.stringify(stored), { flag: 'wx' })
    try { await rename(temp, join(target, 'record.json')) }
    finally { await rm(temp, { force: true }) }
  }
  async function save(name: string, bytes: Buffer, suppliedMime: string) {
    const storedName = safeName(name)
    const type = classify(storedName, bytes, suppliedMime)
    const id = randomUUID()
    const target = directory(id)
    await mkdir(target, { recursive: true })
    try {
      await writeFile(join(target, storedName), bytes, { flag: 'wx' })
      const stored: StoredAttachment = {
        id, name: storedName, storedName, ...type, size: bytes.length, createdAt: new Date().toISOString(),
        status: 'ready',
      }
      if (type.kind === 'workbook') stored.sheetCount = (await workbookFor(stored, bytes)).summary.sheets.length
      await persist(stored)
      return publicRecord(stored)
    } catch (error) {
      parsed.delete(id)
      await rm(target, { recursive: true, force: true })
      throw error
    }
  }
  return {
    add(input: AttachmentInput) {
      return mutate(() => save(input.name, decode(input), input.mimeType))
    },
    /** Main-process picker uses this path to avoid sending workbook base64 over IPC. */
    addFile(path: string) {
      return mutate(async () => save(basename(path), await boundedRead(path, extname(path).toLowerCase() === '.xlsx' ? MAX_WORKBOOK_BYTES : MAX_IMAGE_BYTES), ''))
    },
    get(id: string): Promise<AttachmentRecord> { return queue.then(async () => publicRecord(await ready(await read(id)))) },
    /** Compatibility with saved older clients; new Excel attachments are already ready. */
    confirmWorkbook(id: string, _sheets: SheetImportOptions[]) {
      return mutate(async () => {
        const stored = await read(id)
        if (stored.kind !== 'workbook') throw new Error('这份附件不是工作簿。')
        const record = await ready(stored)
        await persist(record)
        return publicRecord(record)
      })
    },
    remove(id: string) {
      return mutate(async () => {
        const stored = await read(id)
        parsed.delete(id)
        // Only this validated attachment directory is removed; imported workbooks are independent.
        await rm(directory(id), { recursive: true, force: true })
      })
    },
    async preview(id: string): Promise<string | null> {
      await queue
      const stored = await read(id)
      if (stored.kind !== 'image') return null
      const bytes = await boundedRead(join(directory(id), stored.storedName), MAX_IMAGE_BYTES)
      const type = classify(stored.storedName, bytes, stored.mimeType)
      return `data:${type.mimeType};base64,${bytes.toString('base64')}`
    },
    async available(ids: string[]): Promise<ResolvedAttachment[]> {
      await queue
      const result: ResolvedAttachment[] = []
      for (const id of new Set(ids)) {
        uuid.parse(id)
        try {
          const stored = await ready(await read(id))
          const path = join(directory(id), stored.storedName)
          // Check historical image existence without loading pixels. Current resolve remains strict.
          if (stored.kind === 'image' && !(await stat(path)).isFile()) throw new Error('历史图片路径不是文件。')
          result.push({ record: publicRecord(stored), path,
            ...(stored.kind === 'workbook' ? { workbook: await workbookFor(stored) } : {}) })
        } catch (error) {
          if (!missingFile(error)) throw error
        }
      }
      return result
    },
    async resolve(ids: string[]): Promise<ResolvedAttachment[]> {
      await queue
      if (ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length) throw new Error('每条消息最多添加 12 份不同的附件。')
      const result: ResolvedAttachment[] = []
      let imageBytes = 0
      for (const id of ids) {
        const stored = await ready(await read(id))
        const path = join(directory(id), stored.storedName)
        let image: ResolvedAttachment['image']
        if (stored.kind === 'image') {
          const bytes = await boundedRead(path, MAX_IMAGE_BYTES)
          const type = classify(stored.storedName, bytes, stored.mimeType)
          if (!imageTypes.includes(type.mimeType as ImageMimeType)) throw new Error('图片类型无效。')
          imageBytes += bytes.length
          if (imageBytes > MAX_MESSAGE_IMAGE_BYTES) throw new Error('每条消息的图片合计不能超过 20 MB。')
          image = { mimeType: type.mimeType as ImageMimeType, data: bytes.toString('base64') }
        }
        result.push({ record: publicRecord(stored), path, ...(image ? { image } : { workbook: await workbookFor(stored) }) })
      }
      return result
    },
  }
}

export type AttachmentStore = ReturnType<typeof createAttachmentStore>
