import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { AlertCircle, FileSpreadsheet, Globe, ImageIcon, Paperclip, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentGroup, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { AttachmentRecord, DesktopAttachments } from '../../../../desktop/attachment-contract'
import type { DesktopData, ImportPreview, SheetImportOptions, SheetPage } from '../../../../desktop/data-contract'

export type ChatAttachmentItem = {
  id: string
  name: string
  state: 'uploading' | 'confirming' | 'ready' | 'needs_confirmation' | 'error'
  record?: AttachmentRecord
  preview?: string
  error?: string
  file?: File
  sent?: boolean
}
const message = (error: unknown) => error instanceof Error ? error.message : '附件处理失败，请重试。'
const bytesLabel = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
function readBase64(file: File): Promise<string> {
  const limit = /\.xlsx$/i.test(file.name) ? 32 * 1024 * 1024 : 5 * 1024 * 1024
  if (!file.size || file.size > limit) return Promise.reject(new Error(limit > 5 * 1024 * 1024 ? 'Excel 文件需非空且不超过 32 MB。' : '图片需非空且不超过 5 MB。'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取附件，请重新选择。'))
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.readAsDataURL(file)
  })
}

export function useChatAttachments(api: DesktopAttachments | undefined) {
  const [items, setItems] = useState<ChatAttachmentItem[]>([])
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const current = useRef(items)
  current.current = items
  const epoch = useRef(0)
  const change = useCallback((transform: (previous: ChatAttachmentItem[]) => ChatAttachmentItem[]) => {
    const next = transform(current.current)
    current.current = next
    setItems(next)
  }, [])
  const update = useCallback((id: string, patch: Partial<ChatAttachmentItem>) => change((previous) => previous.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)), [change])

  const accept = useCallback(async (record: AttachmentRecord, localId?: string, file?: File, generation = epoch.current) => {
    if (generation !== epoch.current) { await api?.remove(record.id).catch(() => {}); return }
    const item: ChatAttachmentItem = { id: record.id, name: record.name, record, state: record.status, file }
    if (localId) change((previous) => previous.map((entry) => entry.id === localId ? item : entry))
    else change((previous) => [...previous, item])
    if (record.kind === 'image') {
      try { update(record.id, { preview: await api!.preview(record.id) ?? undefined }) }
      catch (failure) { update(record.id, { error: '缩略图暂不可用：' + message(failure) }) }
    }
  }, [api, update, change])

  const upload = useCallback(async (id: string, file: File) => {
    if (!api) return
    const generation = epoch.current
    update(id, { state: 'uploading', error: undefined })
    try {
      const data = await readBase64(file)
      if (generation !== epoch.current) return
      const record = await api.add({ name: file.name, mimeType: file.type, data })
      await accept(record, id, file, generation)
    } catch (failure) { update(id, { state: 'error', error: message(failure) }) }
  }, [api, accept, update])

  const addFiles = useCallback(async (files: FileList | File[]) => {
    if (!api) { setError('请在桌面客户端中添加附件。'); return }
    const selected = Array.from(files)
    if (current.current.length + selected.length > 12) { setError('每条消息最多添加 12 份附件。'); return }
    setError(null)
    const additions = selected.map((file) => ({ id: crypto.randomUUID(), name: file.name, state: 'uploading' as const, file }))
    const generation = epoch.current
    change((previous) => [...previous, ...additions])
    for (const item of additions) { if (generation !== epoch.current) break; await upload(item.id, item.file) }
  }, [api, upload, change])

  const pick = useCallback(async () => {
    if (!api || picking) return
    const generation = epoch.current
    setPicking(true); setError(null)
    try {
      const records = await api.pick()
      if (generation !== epoch.current) { await Promise.all(records.map((record) => api.remove(record.id).catch(() => {}))); return }
      if (current.current.length + records.length > 12) {
        await Promise.all(records.map((record) => api.remove(record.id)))
        throw new Error('每条消息最多添加 12 份附件。')
      }
      for (const record of records) await accept(record, undefined, undefined, generation)
    } catch (failure) { if (generation === epoch.current) setError(message(failure)) }
    finally { if (generation === epoch.current) setPicking(false) }
  }, [api, picking, accept])

  const remove = useCallback(async (id: string) => {
    const item = current.current.find((entry) => entry.id === id)
    if (!item || item.state === 'uploading' || item.state === 'confirming') return
    try {
      if (item.record && !item.sent) await api?.remove(item.record.id)
      change((previous) => previous.filter((entry) => entry.id !== id))
      setError(null)
    } catch (failure) { update(id, { error: message(failure) }) }
  }, [api, update, change])

  const confirm = useCallback(async (id: string, sheets: SheetImportOptions[]) => {
    if (!api) return
    update(id, { state: 'confirming', error: undefined })
    try {
      const record = await api.confirmWorkbook(id, sheets)
      update(id, { record, state: record.status })
    } catch (failure) { update(id, { state: 'needs_confirmation', error: message(failure) }) }
  }, [api, update])

  const retry = useCallback(async (id: string) => {
    const item = current.current.find((entry) => entry.id === id)
    if (item?.file && item.state === 'error') await upload(id, item.file)
    else if (item?.record?.kind === 'image' && api) {
      try { update(id, { preview: await api.preview(id) ?? undefined, error: undefined }) }
      catch (failure) { update(id, { error: message(failure) }) }
    }
  }, [api, update, upload])

  return {
    items, canPick: typeof api?.pick === 'function', readyIds: items.filter((entry) => entry.state === 'ready').map((entry) => entry.id),
    pending: picking || items.some((entry) => entry.state !== 'ready'), error,
    pick, addFiles, remove, retry, confirm,
    clear: () => { epoch.current++; change(() => []); setError(null); setPicking(false) },
    markSent: () => change((previous) => previous.map((entry) => entry.state === 'ready' ? { ...entry, sent: true } : entry)),
    onPaste: (event: ClipboardEvent) => {
      const files = event.clipboardData.files
      if (files.length) { event.preventDefault(); void addFiles(files) }
    },
    onDrop: (event: DragEvent) => {
      if (event.dataTransfer.files.length) { event.preventDefault(); void addFiles(event.dataTransfer.files) }
    },
  }
}
export type ChatAttachments = ReturnType<typeof useChatAttachments>

export function ChatMessageAttachments({ records, api }: { records: AttachmentRecord[]; api?: DesktopAttachments }) {
  return <AttachmentGroup aria-label="消息附件">{records.map((record) => <MessageAttachment key={record.id} record={record} api={api} />)}</AttachmentGroup>
}

function MessageAttachment({ record, api }: { record: AttachmentRecord; api?: DesktopAttachments }) {
  const [preview, setPreview] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let live = true
    if (record.kind === 'image' && api) void api.preview(record.id).then((value) => { if (live) setPreview(value) }).catch(() => { if (live) setUnavailable(true) })
    return () => { live = false }
  }, [api, record.id, record.kind])
  return <Attachment size="sm" state={unavailable ? 'error' : 'done'}>
    <AttachmentMedia variant={preview ? 'image' : 'icon'}>{preview ? <img src={preview} alt={record.name} /> : record.kind === 'image' ? <ImageIcon /> : <FileSpreadsheet />}</AttachmentMedia>
    <AttachmentContent><AttachmentTitle title={record.name}>{record.name}</AttachmentTitle><AttachmentDescription>{unavailable ? '本机附件已不可用' : record.kind === 'workbook' ? `${record.workbook?.sheets.length ?? 0} 张工作表 · ${bytesLabel(record.size)}` : bytesLabel(record.size)}</AttachmentDescription></AttachmentContent>
  </Attachment>
}

export function ChatAttachmentButton({ attachments, disabled }: { attachments: ChatAttachments; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return <><input ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,.xlsx" className="sr-only" tabIndex={-1} aria-label="选择聊天附件" disabled={disabled} onChange={(event) => { if (event.target.files) void attachments.addFiles(event.target.files); event.target.value = '' }} /><Button type="button" variant="ghost" size="icon-sm" aria-label="添加图片或 Excel 附件" title="添加图片或 Excel（也可拖入或粘贴图片）" disabled={disabled} onClick={() => { if (attachments.canPick) void attachments.pick(); else input.current?.click() }}><Paperclip /></Button></>
}

export function WebSearchToggle({ enabled, onChange, disabled }: { enabled: boolean; onChange: (enabled: boolean) => void; disabled?: boolean }) {
  return <Button type="button" variant={enabled ? 'secondary' : 'ghost'} size="sm" aria-pressed={enabled} title={enabled ? '允许搜索互联网并读取网页' : '本轮关闭联网搜索'} disabled={disabled} onClick={() => onChange(!enabled)}><Globe data-icon="inline-start" />联网{enabled ? '已开启' : '已关闭'}</Button>
}

export function ChatAttachmentTray({ attachments, data, disabled }: { attachments: ChatAttachments; data?: DesktopData; disabled?: boolean }) {
  return <div className="flex min-w-0 flex-col gap-2" aria-label="本轮附件">
    {attachments.error && <Alert variant="destructive"><AlertCircle /><AlertDescription>{attachments.error}</AlertDescription></Alert>}
    <AttachmentGroup>
      {attachments.items.map((item) => <Attachment key={item.id} size="sm" state={item.state === 'error' ? 'error' : item.state === 'uploading' ? 'uploading' : item.state === 'confirming' ? 'processing' : 'done'}>
        <AttachmentMedia variant={item.preview ? 'image' : 'icon'}>{item.preview ? <img src={item.preview} alt={item.name} /> : item.record?.kind === 'image' ? <ImageIcon /> : <FileSpreadsheet />}</AttachmentMedia>
        <AttachmentContent><AttachmentTitle title={item.name}>{item.name}</AttachmentTitle><AttachmentDescription>{item.state === 'uploading' ? '正在添加…' : item.state === 'confirming' ? '正在导入…' : item.error ?? (item.state === 'needs_confirmation' ? '请确认工作表和表头' : item.record ? bytesLabel(item.record.size) : '未能添加')}</AttachmentDescription></AttachmentContent>
        <AttachmentActions>
          {item.error && (item.file || item.record?.kind === 'image') && <AttachmentAction aria-label={'重试 ' + item.name} disabled={disabled} onClick={() => void attachments.retry(item.id)}><RefreshCw /></AttachmentAction>}
          <AttachmentAction aria-label={'移除 ' + item.name} disabled={disabled || item.state === 'uploading' || item.state === 'confirming'} onClick={() => void attachments.remove(item.id)}><X /></AttachmentAction>
        </AttachmentActions>
      </Attachment>)}
    </AttachmentGroup>
    {attachments.items.filter((item) => item.record?.preview).map((item) => <WorkbookAttachmentConfirmation key={item.id} preview={item.record!.preview!} data={data} busy={disabled || item.state === 'confirming'} error={item.error} onConfirm={(sheets) => void attachments.confirm(item.id, sheets)} />)}
  </div>
}

function WorkbookAttachmentConfirmation({ preview, data, busy, error, onConfirm }: { preview: ImportPreview; data?: DesktopData; busy?: boolean; error?: string; onConfirm: (sheets: SheetImportOptions[]) => void }) {
  const [active, setActive] = useState(preview.sheets[0]?.sheetId)
  const [included, setIncluded] = useState(() => new Set(preview.sheets.filter((sheet) => sheet.columnCount > 0).map((sheet) => sheet.sheetId)))
  const [headers, setHeaders] = useState<Record<string, string>>({})
  const [page, setPage] = useState<SheetPage | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const sheet = preview.sheets.find((entry) => entry.sheetId === active)
  const header = sheet ? headers[sheet.sheetId] ?? String(sheet.headerRow) : ''
  const valid = (raw: string, max: number) => /^[1-9]\d*$/.test(raw) && Number(raw) <= max ? Number(raw) : null
  const effective = sheet ? valid(header, sheet.headerRow + sheet.rowCount) : null
  useEffect(() => {
    let live = true
    setPage(null); setPreviewError(null)
    if (!data || !active || !effective || !sheet?.columnCount) { setLoading(false); return }
    setLoading(true)
    void data.previewSheet({ previewId: preview.previewId, sheetId: active, headerRow: effective }).then((reply) => {
      if (!live) return
      if (reply.ok) setPage(reply.data)
      else setPreviewError(reply.error.message)
    }).catch((failure) => { if (live) setPreviewError(message(failure)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [data, active, effective, preview.previewId, sheet?.columnCount, attempt])
  const selected = preview.sheets.filter((entry) => included.has(entry.sheetId)).map((entry) => ({ sheetId: entry.sheetId, headerRow: valid(headers[entry.sheetId] ?? String(entry.headerRow), entry.headerRow + entry.rowCount) }))
  const canConfirm = selected.length > 0 && selected.every((entry) => entry.headerRow !== null) && !busy && !loading
  return <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3" aria-label={'确认导入 ' + preview.fileName}>
    <FieldSet><FieldLegend>导入 {preview.fileName}</FieldLegend><FieldDescription>选择工作表并确认表头，导入后助手才能读取数据。</FieldDescription>
      <FieldGroup className="gap-3">
        {preview.sheets.map((entry) => <Field key={entry.sheetId} orientation="horizontal" data-disabled={busy || entry.columnCount === 0}>
          <Checkbox id={`${preview.previewId}-${entry.sheetId}`} checked={included.has(entry.sheetId)} disabled={busy || entry.columnCount === 0} onCheckedChange={(checked) => setIncluded((previous) => { const next = new Set(previous); if (checked === true) next.add(entry.sheetId); else next.delete(entry.sheetId); return next })} />
          <FieldLabel htmlFor={`${preview.previewId}-${entry.sheetId}`}>{entry.name}</FieldLabel>
          <Button type="button" variant="ghost" size="xs" disabled={busy || entry.columnCount === 0} onClick={() => setActive(entry.sheetId)}>{active === entry.sheetId ? '正在预览' : '预览'}</Button>
        </Field>)}
        {sheet && <Field data-invalid={effective === null} data-disabled={busy}><FieldLabel htmlFor={`${preview.previewId}-header`}>{sheet.name}的表头行</FieldLabel><Input id={`${preview.previewId}-header`} type="number" min={1} max={sheet.headerRow + sheet.rowCount} value={header} disabled={busy} aria-invalid={effective === null} onChange={(event) => setHeaders((previous) => ({ ...previous, [sheet.sheetId]: event.target.value }))} /><FieldDescription>{effective === null ? '请输入有效的表头行号。' : '如果文件开头是标题，请改为列名所在的行。'}</FieldDescription></Field>}
      </FieldGroup>
    </FieldSet>
    {loading && <p role="status">正在读取预览…</p>}
    {previewError && <Alert><AlertCircle /><AlertDescription>{previewError}<Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => setAttempt((value) => value + 1)}>重试预览</Button></AlertDescription></Alert>}
    {page && <div className="max-h-48 overflow-auto"><Table><TableHeader><TableRow>{page.columns.slice(0, 8).map((column) => <TableHead key={column.id}>{column.id} · {column.label}</TableHead>)}</TableRow></TableHeader><TableBody>{page.rows.slice(0, 4).map((row) => <TableRow key={row.excelRow}>{page.columns.slice(0, 8).map((column) => <TableCell key={column.id}>{String(row.values[column.id] ?? '')}</TableCell>)}</TableRow>)}</TableBody></Table></div>}
    {error && <Alert variant="destructive"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    <Button type="button" size="sm" disabled={!canConfirm} onClick={() => onConfirm(selected.map((entry) => ({ sheetId: entry.sheetId, headerRow: entry.headerRow! })))}>{busy ? '正在导入…' : `确认导入 ${selected.length} 张工作表`}</Button>
  </section>
}
