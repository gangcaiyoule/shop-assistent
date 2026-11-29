import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { ArtifactScope, OutputArtifact } from './artifact-contract.js'
import type { ChartPayload, QueryResult } from './data-contract.js'
import { chartSpecSchema, queryResultSchema, validateChartSpec } from './chart-spec.js'

export const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024
export const MAX_ARTIFACT_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_DATASET_BYTES = 10 * 1024 * 1024
const MAX_PIXELS = 40_000_000
const scopeSchema = z.object({ workspaceId: z.string().min(1).max(128), runId: z.uuid(), conversationId: z.uuid().optional(), taskId: z.uuid().optional() })
const recordSchema = z.object({
  id: z.uuid(), kind: z.enum(['image', 'file', 'chart']), title: z.string().min(1).max(240), name: z.string().min(1).max(240),
  mimeType: z.string().min(1).max(120), sizeBytes: z.int().positive().max(MAX_ARTIFACT_BYTES), createdAt: z.iso.datetime(),
  scope: scopeSchema, width: z.int().positive().optional(), height: z.int().positive().optional(), chartId: z.uuid().optional(),
  storedName: z.string().min(1).max(240), sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
type StoredRecord = z.infer<typeof recordSchema>
const comparisonSchema = z.object({
  baseline: z.object({ from: z.string(), to: z.string(), total: z.number().finite().nullable(), daysPresent: z.int().nonnegative(), daysExpected: z.int().nonnegative() }),
  current: z.object({ from: z.string(), to: z.string(), total: z.number().finite().nullable(), daysPresent: z.int().nonnegative(), daysExpected: z.int().nonnegative() }),
  absoluteChange: z.number().finite().nullable(), percentChange: z.number().finite().nullable(), unit: z.string().max(40).optional(),
})
const payloadSchema = z.object({ chartId: z.uuid(), spec: chartSpecSchema, result: queryResultSchema, comparison: comparisonSchema.optional() })
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  return crc >>> 0
})
function validatePng(bytes: Buffer) {
  let offset = 8, chunks = 0, imageData = false, ended = false
  while (offset + 12 <= bytes.length && chunks++ < 10_000) {
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length
    if (end > bytes.length) throw new Error('PNG 图片尚未完整写入。')
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
    if (chunks === 1 && (type !== 'IHDR' || length !== 13)) throw new Error('PNG 图片头无效。')
    let crc = 0xffffffff
    for (let index = offset + 4; index < end - 4; index += 1) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(end - 4)) throw new Error('PNG 图片校验失败，文件可能损坏。')
    if (type === 'IDAT' && length > 0) imageData = true
    if (type === 'IEND') { ended = length === 0 && end === bytes.length; break }
    offset = end
  }
  if (!ended || !imageData) throw new Error('PNG 图片没有完整的图像数据。')
}

export function artifactName(raw: string) {
  let name = basename(raw.replaceAll('\\', '/')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/g, '')
  if (!name || /^\.+$/.test(name)) name = 'output'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name
  if (name.length > 200) name = name.slice(0, 180) + extname(name).slice(0, 20)
  return name
}

export async function readArtifactFile(path: string, maxBytes: number, allowedRoots: string[]) {
  if (!allowedRoots.length) throw new Error('没有授权读取这个产物目录。')
  const canonical = await realpath(path).catch(() => { throw new Error('产物文件不存在，请先生成并确认文件已写入。') })
  const roots = await Promise.all(allowedRoots.map((root) => realpath(root)))
  if (!roots.some((root) => { const location = relative(root, canonical); return !isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep) })) throw new Error('产物文件不在本次授权工作目录内。')
  const file = await open(canonical, 'r')
  try {
    const before = await file.stat()
    if (!before.isFile() || before.size < 1 || before.size > maxBytes) throw new Error(`产物必须是非空文件，且不超过 ${Math.floor(maxBytes / 1024 / 1024)} MB。`)
    const buffer = Buffer.allocUnsafe(before.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await file.stat()
    if (offset !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('产物在读取时发生变化，请在脚本完成后重新登记。')
    return { path: canonical, bytes: buffer.subarray(0, offset) }
  } finally { await file.close() }
}

function imageInfo(bytes: Buffer) {
  let mimeType: string, width = 0, height = 0
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.subarray(12, 16).toString() === 'IHDR') {
    mimeType = 'image/png'; width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20)
    if (!bytes.subarray(-12).equals(Buffer.from([0,0,0,0,73,69,78,68,174,66,96,130]))) throw new Error('PNG 图片尚未完整写入。')
    // Validate chunks after the cheap pixel bound below; headers alone do not prove a usable image.
  } else if (bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString()) && bytes.at(-1) === 0x3b) {
    mimeType = 'image/gif'; width = bytes.readUInt16LE(6); height = bytes.readUInt16LE(8)
  } else if (bytes.length >= 30 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
    mimeType = 'image/webp'
    if (bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error('WebP 图片尚未完整写入。')
    const format = bytes.subarray(12, 16).toString()
    if (format === 'VP8X') { width = bytes.readUIntLE(24, 3) + 1; height = bytes.readUIntLE(27, 3) + 1 }
    else if (format === 'VP8L' && bytes[20] === 0x2f) { const bits = bytes.readUInt32LE(21); width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1 }
    else if (format === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) { width = bytes.readUInt16LE(26) & 0x3fff; height = bytes.readUInt16LE(28) & 0x3fff }
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    mimeType = 'image/jpeg'
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset++] !== 0xff) break
      while (bytes[offset] === 0xff) offset += 1
      const marker = bytes[offset++]
      if (marker === 0xda || marker === 0xd9) break
      const length = bytes.readUInt16BE(offset)
      if (length < 2 || offset + length > bytes.length) break
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) { height = bytes.readUInt16BE(offset + 3); width = bytes.readUInt16BE(offset + 5); break }
      offset += length
    }
  } else throw new Error('请选择完整的 PNG、JPEG、GIF 或 WebP 图片。')
  if (!width || !height || width * height > MAX_PIXELS || width > 20_000 || height > 20_000) throw new Error('图片尺寸无效或超过 4000 万像素。')
  if (mimeType === 'image/png') validatePng(bytes)
  return { mimeType, width, height }
}

const fileMimes: Record<string, string> = {
  '.pdf': 'application/pdf', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/markdown', '.zip': 'application/zip',
}
function classify(name: string, bytes: Buffer, imageOnly: boolean) {
  const extension = extname(name).toLowerCase()
  const extensions: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
  if (extensions[extension] || imageOnly) {
    if (bytes.length > MAX_ARTIFACT_IMAGE_BYTES) throw new Error('产物图片不能超过 10 MB。')
    const info = imageInfo(bytes)
    if (extensions[extension] !== info.mimeType) throw new Error('图片内容与扩展名不一致。')
    return { kind: 'image' as const, ...info }
  }
  const mimeType = fileMimes[extension]
  if (!mimeType) throw new Error('暂不支持发布这个文件类型，请导出为图片、PDF、Office、CSV、JSON、Markdown、文本或 ZIP。')
  if (extension === '.pdf' && bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('文件内容不是有效 PDF。')
  if (['.xlsx', '.docx', '.pptx', '.zip'].includes(extension) && (bytes[0] !== 0x50 || bytes[1] !== 0x4b)) throw new Error('文件内容与 Office 或 ZIP 类型不一致。')
  return { kind: 'file' as const, mimeType }
}
function publicArtifact(record: StoredRecord): OutputArtifact {
  const { storedName: _storedName, sha256: _sha256, ...artifact } = record
  return structuredClone(artifact)
}
function sameScope(left: ArtifactScope, right: ArtifactScope) {
  return left.workspaceId === right.workspaceId && (left.conversationId && right.conversationId ? left.conversationId === right.conversationId : left.runId === right.runId)
}

export function createArtifactStore(profile: string) {
  const root = resolve(profile, 'artifacts')
  let serial: Promise<unknown> = Promise.resolve()
  function mutate<T>(action: () => Promise<T>): Promise<T> { const pending = serial.then(action); serial = pending.catch(() => {}); return pending }
  const directory = (id: string) => join(root, z.uuid().parse(id))
  async function read(id: string) {
    const record = recordSchema.parse(JSON.parse(await readFile(join(directory(id), 'record.json'), 'utf8')))
    if (record.id !== id || artifactName(record.storedName) !== record.storedName) throw new Error('产物记录无效，请保留原文件后重新登记。')
    return record
  }
  async function bytesFor(record: StoredRecord) {
    const value = await readArtifactFile(join(directory(record.id), record.storedName), MAX_ARTIFACT_BYTES, [directory(record.id)])
    if (value.bytes.length !== record.sizeBytes || digest(value.bytes) !== record.sha256) throw new Error('保存的产物已改变或损坏，请重新生成。')
    return value.bytes
  }
  async function publish(scope: ArtifactScope, bytes: Buffer, metadata: Omit<OutputArtifact, 'id' | 'createdAt' | 'scope' | 'sizeBytes'>, stableId?: string) {
    scopeSchema.parse(scope)
    const id = stableId ?? randomUUID(), createdAt = new Date().toISOString(), storedName = 'content' + extname(metadata.name).toLowerCase()
    if (bytes.length > MAX_ARTIFACT_BYTES) throw new Error('产物超过 32 MB，无法登记。')
    const record = recordSchema.parse({ ...metadata, id, createdAt, scope, storedName, sizeBytes: bytes.length, sha256: digest(bytes) })
    try {
      const existing = await read(id)
      if (!sameScope(existing.scope, scope) || existing.sha256 !== record.sha256) throw new Error('产物编号已存在且内容不同。')
      await bytesFor(existing)
      return publicArtifact(existing)
    } catch (error) { if (!missing(error)) throw error }
    await mkdir(root, { recursive: true })
    const entries = await readdir(root, { withFileTypes: true })
    if (entries.filter((entry) => entry.isDirectory() && z.uuid().safeParse(entry.name).success).length >= 5000) throw new Error('本机产物已达 5000 个，请先归档不需要的产物。')
    const staging = join(root, `.${id}.${randomUUID()}.pending`)
    await mkdir(staging)
    try {
      await writeFile(join(staging, storedName), bytes, { flag: 'wx', mode: 0o600 })
      await writeFile(join(staging, 'record.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      await rename(staging, directory(id))
    } finally { await rm(staging, { recursive: true, force: true }) }
    return publicArtifact(record)
  }
  function resultPath(scope: ArtifactScope, id: string) {
    scopeSchema.parse(scope)
    if (!id || id.length > 128) throw new Error('数据结果编号无效。')
    const owner = [scope.workspaceId, scope.conversationId ? 'conversation' : 'run', scope.conversationId ?? scope.runId]
    return join(root, 'datasets', digest(JSON.stringify(owner)), digest(id) + '.json')
  }
  const store = {
    async publishFile(scope: ArtifactScope, input: { path: string; title?: string; kind?: 'image' | 'file' }, options: { allowedRoots: string[] }) {
      const source = await readArtifactFile(input.path, input.kind === 'image' ? MAX_ARTIFACT_IMAGE_BYTES : MAX_ARTIFACT_BYTES, options.allowedRoots)
      const name = artifactName(basename(source.path)), classification = classify(name, source.bytes, input.kind === 'image')
      return mutate(() => publish(scope, source.bytes, { ...classification, title: input.title?.trim().slice(0, 240) || name, name }))
    },
    async saveResult(scope: ArtifactScope, input: QueryResult) {
      const result = queryResultSchema.parse(input), encoded = JSON.stringify(result)
      if (Buffer.byteLength(encoded) > MAX_DATASET_BYTES) throw new Error('图表数据不能超过 10 MB。')
      const path = resultPath(scope, result.resultId)
      await mutate(async () => {
        await mkdir(dirname(path), { recursive: true })
        try {
          const existing = await readFile(path, 'utf8')
          if (existing !== encoded) throw new Error('数据结果编号已存在且内容不同，请使用新的编号。')
          return
        } catch (error) { if (!missing(error)) throw error }
        const temporary = path + '.' + randomUUID() + '.tmp'
        try { await writeFile(temporary, encoded, { flag: 'wx', mode: 0o600 }); await rename(temporary, path) }
        finally { await rm(temporary, { force: true }) }
      })
    },
    async getResult(scope: ArtifactScope, resultId: string): Promise<QueryResult | undefined> {
      try {
        const source = await readArtifactFile(resultPath(scope, resultId), MAX_DATASET_BYTES, [root])
        const result = queryResultSchema.parse(JSON.parse(source.bytes.toString('utf8')))
        if (result.resultId !== resultId) throw new Error('数据结果记录不匹配。')
        return result
      } catch (error) { if (missing(error) || (error instanceof Error && error.message.startsWith('产物文件不存在'))) return undefined; throw error }
    },
    async saveChart(scope: ArtifactScope, input: ChartPayload) {
      const payload = payloadSchema.parse(input) as ChartPayload
      const error = validateChartSpec(payload.result, payload.spec)
      if (error) throw new Error(error)
      await store.saveResult(scope, payload.result)
      const bytes = Buffer.from(JSON.stringify(payload))
      return mutate(() => publish(scope, bytes, { kind: 'chart', title: payload.spec.title, name: artifactName(payload.spec.title) + '.chart.json', mimeType: 'application/json', chartId: payload.chartId }, payload.chartId))
    },
    async list(filter: { conversationId?: string; workspaceId?: string; taskId?: string; runId?: string } = {}): Promise<OutputArtifact[]> {
      let entries
      try { entries = await readdir(root, { withFileTypes: true }) } catch (error) { if (missing(error)) return []; throw error }
      const result: OutputArtifact[] = []
      for (const entry of entries) if (entry.isDirectory() && z.uuid().safeParse(entry.name).success) {
        let record: StoredRecord
        try { record = await read(entry.name) }
        catch { continue } // Preserve damaged records; one artifact cannot hide unrelated usable outputs.
        if (Object.entries(filter).every(([key, value]) => value === undefined || record.scope[key as keyof ArtifactScope] === value)) result.push(publicArtifact(record))
      }
      return result.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    },
    async preview(id: string): Promise<{ mimeType: string; dataUrl: string } | null> {
      const record = await read(id)
      if (record.kind !== 'image') return null
      const bytes = await bytesFor(record)
      imageInfo(bytes)
      return { mimeType: record.mimeType, dataUrl: `data:${record.mimeType};base64,${bytes.toString('base64')}` }
    },
    async chart(id: string): Promise<ChartPayload | null> {
      const record = await read(id)
      if (record.kind !== 'chart') return null
      const payload = payloadSchema.parse(JSON.parse((await bytesFor(record)).toString('utf8'))) as ChartPayload
      if (payload.chartId !== record.chartId) throw new Error('图表内容与登记记录不一致。')
      const error = validateChartSpec(payload.result, payload.spec)
      if (error) throw new Error(error)
      return payload
    },
    async resolvePath(id: string) { const record = await read(id); await bytesFor(record); return { path: join(directory(id), record.storedName), artifact: publicArtifact(record) } },
    async copyTo(id: string, targetPath: string) {
      const record = await read(id), bytes = await bytesFor(record), target = resolve(targetPath)
      const inside = relative(root, target)
      if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep)) throw new Error('另存位置不能覆盖应用的产物存储。')
      const temporary = target + '.' + randomUUID() + '.tmp'
      try { await writeFile(temporary, bytes, { flag: 'wx' }); await rename(temporary, target) }
      finally { await rm(temporary, { force: true }) }
    },
  }
  return store
}
export type ArtifactStore = ReturnType<typeof createArtifactStore>
