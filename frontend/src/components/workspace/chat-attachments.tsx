import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { AlertCircle, FileSpreadsheet, Globe, ImageIcon, Paperclip, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentGroup, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { AttachmentRecord, DesktopAttachments } from '../../../../desktop/attachment-contract'

export type ChatAttachmentItem = {
  id: string
  name: string
  state: 'uploading' | 'ready' | 'error'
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
    const item: ChatAttachmentItem = { id: record.id, name: record.name, record, state: record.status === 'ready' ? 'ready' : 'error', file,
      ...(record.status !== 'ready' ? { error: '请移除此旧附件后重新添加。' } : {}) }
    if (localId) change((previous) => previous.map((entry) => entry.id === localId ? item : entry))
    else change((previous) => [...previous, item])
    if (record.kind === 'image') {
      try {
        const preview = await api!.preview(record.id)
        update(record.id, preview ? { preview } : { error: '图片预览暂不可用，请重试。' })
      }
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
    if (!item || item.state === 'uploading') return
    try {
      if (item.record && !item.sent) await api?.remove(item.record.id)
      change((previous) => previous.filter((entry) => entry.id !== id))
      setError(null)
    } catch (failure) { update(id, { error: message(failure) }) }
  }, [api, update, change])

  const retry = useCallback(async (id: string) => {
    const item = current.current.find((entry) => entry.id === id)
    if (item?.file && item.state === 'error') await upload(id, item.file)
    else if (item?.record?.kind === 'image' && api) {
      try {
        const preview = await api.preview(id)
        update(id, { preview: preview ?? undefined, error: preview ? undefined : '图片预览暂不可用，请重试。' })
      }
      catch (failure) { update(id, { error: message(failure) }) }
    }
  }, [api, update, upload])

  return {
    items, canPick: typeof api?.pick === 'function', readyIds: items.filter((entry) => entry.state === 'ready').map((entry) => entry.id),
    pending: picking || items.some((entry) => entry.state !== 'ready'), error,
    pick, addFiles, remove, retry,
    clear: () => { epoch.current++; change(() => []); setError(null); setPicking(false) },
    // Accepted messages own these files. Consume only the composer references, preserving the stored bytes for history.
    markSentAndClear: (ids: string[]) => change((previous) => previous.filter((entry) => !ids.includes(entry.id))),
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

function workbookDescription(record: AttachmentRecord) {
  const count = record.sheetCount ?? record.workbook?.sheets.length
  return `Excel${count === undefined ? '' : ` · ${count} 张工作表`} · ${bytesLabel(record.size)}`
}

function ImageAttachment({ name, preview, state = 'done', description, actions, history = false }: {
  name: string; preview?: string | null; state?: 'uploading' | 'error' | 'done'; description: string
  actions?: import('react').ReactNode; history?: boolean
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [preview])
  const available = Boolean(preview && !failed)
  return <Dialog>
    <Attachment orientation="vertical" size={history ? 'default' : 'sm'} state={failed ? 'error' : state} className={history ? 'w-40' : 'w-24'}>
      <AttachmentMedia variant={available ? 'image' : 'icon'}>{available ? <img src={preview!} alt={name} onError={() => setFailed(true)} /> : <ImageIcon />}</AttachmentMedia>
      <AttachmentContent><AttachmentTitle title={name}>{name}</AttachmentTitle><AttachmentDescription>{failed ? '无法显示图片，请重新添加。' : description}</AttachmentDescription></AttachmentContent>
      <DialogTrigger asChild><AttachmentTrigger aria-label={'预览图片 ' + name} disabled={!available} /></DialogTrigger>
      {actions}
    </Attachment>
    <DialogContent showCloseButton={false} className="w-[min(960px,calc(100vw-24px))] max-h-[calc(100dvh-24px)] overflow-y-auto sm:max-w-none">
      <DialogHeader className="pr-8"><DialogTitle className="break-all">{name}</DialogTitle><DialogDescription>完整图片预览</DialogDescription></DialogHeader>
      <DialogClose asChild><Button type="button" variant="ghost" size="icon-sm" className="absolute top-3 right-3" aria-label="关闭图片预览"><X /></Button></DialogClose>
      {available ? <img src={preview!} alt={name} className="max-h-[calc(100dvh-160px)] w-full object-contain" /> : <p>图片暂不可用。</p>}
    </DialogContent>
  </Dialog>
}

function MessageAttachment({ record, api }: { record: AttachmentRecord; api?: DesktopAttachments }) {
  const [preview, setPreview] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let live = true
    setPreview(null); setUnavailable(false)
    if (record.kind === 'image') {
      if (!api) setUnavailable(true)
      else void api.preview(record.id).then((value) => { if (live) { setPreview(value); setUnavailable(!value) } }).catch(() => { if (live) setUnavailable(true) })
    }
    return () => { live = false }
  }, [api, record.id, record.kind])
  if (record.kind === 'image') return <ImageAttachment name={record.name} preview={preview} history state={unavailable ? 'error' : 'done'} description={unavailable ? '本机图片已不可用' : bytesLabel(record.size)} />
  return <Attachment size="sm"><AttachmentMedia><FileSpreadsheet /></AttachmentMedia><AttachmentContent><AttachmentTitle title={record.name}>{record.name}</AttachmentTitle><AttachmentDescription>{workbookDescription(record)}</AttachmentDescription></AttachmentContent></Attachment>
}

export function ChatAttachmentButton({ attachments, disabled }: { attachments: ChatAttachments; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return <><input ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,.xlsx" className="sr-only" tabIndex={-1} aria-label="选择聊天附件" disabled={disabled} onChange={(event) => { if (event.target.files) void attachments.addFiles(event.target.files); event.target.value = '' }} /><Button type="button" variant="ghost" size="icon-sm" aria-label="添加图片或 Excel 附件" title="添加图片或 Excel（也可拖入或粘贴图片）" disabled={disabled} onClick={() => { if (attachments.canPick) void attachments.pick(); else input.current?.click() }}><Paperclip /></Button></>
}

export function WebSearchToggle({ enabled, onChange, disabled }: { enabled: boolean; onChange: (enabled: boolean) => void; disabled?: boolean }) {
  return <Button type="button" variant={enabled ? 'secondary' : 'ghost'} size="sm" aria-pressed={enabled} title={enabled ? '允许搜索互联网并读取网页' : '本轮关闭联网搜索'} disabled={disabled} onClick={() => onChange(!enabled)}><Globe data-icon="inline-start" />联网{enabled ? '已开启' : '已关闭'}</Button>
}

export function ChatAttachmentTray({ attachments, disabled }: { attachments: ChatAttachments; disabled?: boolean }) {
  return <div className="flex min-w-0 flex-col gap-2" aria-label="本轮附件">
    {attachments.error && <Alert variant="destructive"><AlertCircle /><AlertDescription>{attachments.error}</AlertDescription></Alert>}
    <AttachmentGroup>
      {attachments.items.map((item) => {
        const isImage = item.record?.kind === 'image' || item.file?.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(item.name)
        const state = item.state === 'error' ? 'error' : item.state === 'uploading' ? 'uploading' : 'done'
        const description = item.state === 'uploading' ? '正在添加…' : item.error ?? (item.record ? isImage ? bytesLabel(item.record.size) : workbookDescription(item.record) : '未能添加')
        const actions = <AttachmentActions>
          {item.error && (item.file || item.record?.kind === 'image') && <AttachmentAction aria-label={'重试 ' + item.name} disabled={disabled} onClick={() => void attachments.retry(item.id)}><RefreshCw /></AttachmentAction>}
          <AttachmentAction aria-label={'移除 ' + item.name} disabled={disabled || item.state === 'uploading'} onClick={() => void attachments.remove(item.id)}><X /></AttachmentAction>
        </AttachmentActions>
        return isImage ? <ImageAttachment key={item.id} name={item.name} preview={item.preview} state={state} description={description} actions={actions} />
          : <Attachment key={item.id} size="sm" state={state}><AttachmentMedia><FileSpreadsheet /></AttachmentMedia><AttachmentContent><AttachmentTitle title={item.name}>{item.name}</AttachmentTitle><AttachmentDescription>{description}</AttachmentDescription></AttachmentContent>{actions}</Attachment>
      })}
    </AttachmentGroup>
  </div>
}
