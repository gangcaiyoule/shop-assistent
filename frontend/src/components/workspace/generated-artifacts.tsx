import { useEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, ChevronDown, CircleAlert, Download, ExternalLink, FileSpreadsheet, FileText, FolderOpen, RefreshCw } from '@/components/icons'
import { DropdownMenu } from 'radix-ui'
import type { ArtifactPreview, DesktopArtifacts, OutputArtifact } from '../../../../desktop/artifact-contract'
import type { ChartPayload } from '../../../../desktop/data-contract'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Attachment, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { buildChartModel, chartPanelModels } from '@/desktop/charts/chart-model'
import { ChartPlot } from '@/desktop/charts/chart-plot'
import { ChartLegend } from '@/desktop/charts/chart-legend'
import type { SeriesVisibility } from '@/desktop/charts/chart-selection'
import { errorMessage } from '@/lib/errors'
import { ImageActionMenu, ImagePreview } from './image-preview'
import './chat-attachments.css'
import './generated-artifacts.css'

export type GeneratedArtifactsProps = { artifacts: OutputArtifact[]; api: DesktopArtifacts; onOpenChart?: (chart: ChartPayload) => void }
function sizeLabel(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB` }

function useImagePreview(artifact: OutputArtifact | null, api: DesktopArtifacts) {
  const [preview, setPreview] = useState<ArtifactPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const id = artifact?.id, image = artifact?.kind === 'image'
  useEffect(() => {
    let current = true
    setPreview(null); setError(null)
    if (!id || !image) { setLoading(false); return }
    setLoading(true)
    void api.preview(id).then((value) => {
      if (!current) return
      if (!value || !/^image\/(png|jpeg|gif|webp)$/.test(value.mimeType) || !value.dataUrl.startsWith(`data:${value.mimeType};base64,`)) throw new Error('图片预览格式无效。')
      setPreview(value)
    }).catch((cause) => { if (current) setError(errorMessage(cause, '无法读取图片预览。')) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, id, image, attempt])
  return { preview, loading, error, setError, retry: () => setAttempt((value) => value + 1) }
}

function PublishedImage({ artifact, api }: { artifact: OutputArtifact; api: DesktopArtifacts }) {
  const image = useImagePreview(artifact, api)
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const operations = { onCopy: api.copyImage ? () => api.copyImage(artifact.id) : undefined, onDownload: () => api.save(artifact.id) }
  return <figure className="generated-artifact-image">
    {image.loading ? <Skeleton className="h-40 w-full" aria-label="正在读取生成的图片" /> : image.error ? <Alert variant="destructive"><CircleAlert /><AlertDescription>{image.error}<Button type="button" variant="outline" size="sm" onClick={image.retry}><RefreshCw data-icon="inline-start" />重新加载图片</Button></AlertDescription></Alert>
      : image.preview && <ImageActionMenu {...operations}><button ref={opener} type="button" className="generated-image-trigger" onClick={() => setOpen(true)} aria-label={`放大查看：${artifact.title}`}><img src={image.preview.dataUrl} alt={artifact.title} width={artifact.width} height={artifact.height} onError={() => image.setError('这张图片无法解码，请重新生成。')} /></button></ImageActionMenu>}
    <figcaption>{artifact.title || artifact.name}</figcaption>
    {image.preview && !image.error && <ImagePreview name={artifact.title || artifact.name} src={image.preview.dataUrl} open={open} onOpenChange={setOpen} opener={opener.current} {...operations} onError={() => { image.setError('这张图片无法解码，请重新生成。'); setOpen(false) }} />}
  </figure>
}

export function GeneratedArtifacts({ artifacts, api, onOpenChart }: GeneratedArtifactsProps) {
  const [selected, setSelected] = useState<OutputArtifact | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function action(key: string, operation: () => Promise<unknown>) {
    if (busy) return
    setBusy(key); setError(null); setNotice(null)
    try { const result = await operation(); if (result === true && mounted.current) setNotice('文件已另存。') }
    catch (cause) { if (mounted.current) setError(errorMessage(cause, '产物操作失败，请重试。')) }
    finally { if (mounted.current) setBusy(null) }
  }
  function preview(artifact: OutputArtifact, button: HTMLButtonElement) { opener.current = button; setSelected(artifact); setError(null) }
  if (!artifacts.length) return null
  return <section className="generated-artifacts" aria-label="助手生成的图片和文件">
    {artifacts.map((artifact) => {
      const Icon = artifact.kind === 'chart' ? ChartNoAxesCombined : /\.xlsx$/i.test(artifact.name) ? FileSpreadsheet : FileText
      const name = artifact.title || artifact.name
      const description = artifact.kind === 'chart' ? '交互图表' : /\.xlsx$/i.test(artifact.name) ? 'Excel 工作簿' : /\.pdf$/i.test(artifact.name) ? 'PDF 文档' : '文件'
      return <div key={artifact.id} className="generated-artifact" data-kind={artifact.kind}>
        {artifact.kind === 'image' ? <PublishedImage artifact={artifact} api={api} />
          : <Attachment size="sm" className="compact-file-attachment generated-file-card"><AttachmentMedia><Icon aria-hidden="true" /></AttachmentMedia>
            <AttachmentContent><AttachmentTitle title={name}>{name}</AttachmentTitle><AttachmentDescription>{description} · {sizeLabel(artifact.sizeBytes)}</AttachmentDescription></AttachmentContent>
            <div className="generated-file-actions">
              {artifact.kind === 'chart' ? <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={(event) => preview(artifact, event.currentTarget)}>查看图表</Button>
                : <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void action(`open:${artifact.id}`, () => api.open(artifact.id))}>打开</Button>}
              <DropdownMenu.Root><DropdownMenu.Trigger asChild><Button type="button" variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`更多文件操作 ${name}`}><ChevronDown /></Button></DropdownMenu.Trigger>
                <DropdownMenu.Portal><DropdownMenu.Content className="sheet-column-menu generated-file-menu" align="end" sideOffset={5}><DropdownMenu.Group>
                  {artifact.kind === 'chart' && <DropdownMenu.Item className="sheet-menu-option" onSelect={() => void action(`open:${artifact.id}`, () => api.open(artifact.id))}><ExternalLink />打开文件</DropdownMenu.Item>}
                  <DropdownMenu.Item className="sheet-menu-option" onSelect={() => void action(`save:${artifact.id}`, () => api.save(artifact.id))}><Download />另存为</DropdownMenu.Item>
                  <DropdownMenu.Item className="sheet-menu-option" onSelect={() => void action(`reveal:${artifact.id}`, () => api.reveal(artifact.id))}><FolderOpen />在文件夹中显示</DropdownMenu.Item>
                </DropdownMenu.Group></DropdownMenu.Content></DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          </Attachment>}
      </div>
    })}
    {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
    {notice && <p className="generated-artifact-notice" role="status">{notice}</p>}
    <Sheet open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null) }}>
      <SheetContent className="generated-artifact-viewer" onCloseAutoFocus={(event) => { event.preventDefault(); opener.current?.focus() }}>
        <SheetHeader><SheetTitle>{selected?.title ?? '生成产物'}</SheetTitle><SheetDescription>{selected ? `${selected.name} · ${sizeLabel(selected.sizeBytes)}` : '查看生成产物'}</SheetDescription></SheetHeader>
        {selected && <ArtifactViewer key={selected.id} artifact={selected} api={api} onOpenChart={onOpenChart ? (chart) => { setSelected(null); onOpenChart(chart) } : undefined} />}
        {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
        {notice && <p className="generated-artifact-notice" role="status">{notice}</p>}
        {selected && <div className="generated-artifact-viewer-footer"><Button type="button" variant="outline" disabled={!!busy} onClick={() => void action(`save:${selected.id}`, () => api.save(selected.id))}><Download data-icon="inline-start" />另存为</Button><Button type="button" variant="outline" disabled={!!busy} onClick={() => void action(`open:${selected.id}`, () => api.open(selected.id))}><ExternalLink data-icon="inline-start" />打开文件</Button></div>}
      </SheetContent>
    </Sheet>
  </section>
}

function ArtifactViewer({ artifact, api, onOpenChart }: { artifact: OutputArtifact; api: DesktopArtifacts; onOpenChart?: (chart: ChartPayload) => void }) {
  const [chart, setChart] = useState<ChartPayload | null>(null)
  const [loading, setLoading] = useState(artifact.kind === 'chart')
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [visibility, setVisibility] = useState<SeriesVisibility>({})
  useEffect(() => {
    let current = true
    if (artifact.kind !== 'chart') return
    setLoading(true); setError(null)
    void api.chart(artifact.id).then((value) => { if (current) { if (!value) throw new Error('找不到已登记的图表。'); setChart(value) } })
      .catch((cause) => { if (current) setError(errorMessage(cause, '无法读取图表。')) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, artifact.id, artifact.kind, attempt])
  const model = chart ? buildChartModel(chart) : null
  return <div className="generated-artifact-viewer-body">
    {loading && <Skeleton className="h-64 w-full" role="status" aria-label="正在读取产物" />}
    {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}<Button type="button" variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>重新加载</Button></AlertDescription></Alert>}
    {typeof model === 'string' && <Alert variant="destructive"><AlertDescription>{model}</AlertDescription></Alert>}
    {model && typeof model !== 'string' && <div className="generated-artifact-chart-preview">{chartPanelModels(model).map((panel) => <figure key={panel.panelId}><figcaption>{panel.yLabel}</figcaption><ChartLegend model={panel} visibility={visibility} onChange={setVisibility} /><ChartPlot model={panel} comparison={chart?.comparison} visibility={visibility} /></figure>)}{onOpenChart && chart && <Button type="button" onClick={() => onOpenChart(chart)}><ChartNoAxesCombined data-icon="inline-start" />在分析图表中查看</Button>}</div>}
  </div>
}
