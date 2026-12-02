import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Expand, LoaderCircle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { pictureDocument } from './picture-teach-model'
import './picture-teach.css'

function PictureFrame({ srcDoc, title, onEscape }: { srcDoc: string; title: string; onEscape?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(320)
  const [ready, setReady] = useState(false)
  const observer = useRef<ResizeObserver | null>(null)
  const detach = useRef<(() => void) | null>(null)
  useEffect(() => {
    return () => { observer.current?.disconnect(); detach.current?.() }
  }, [])
  function measure() {
    observer.current?.disconnect()
    detach.current?.()
    const body = frame.current?.contentDocument?.body
    if (!body) return
    const resize = () => { setHeight(Math.min(2400, Math.max(160, Math.ceil(body.getBoundingClientRect().height)))); setReady(true) }
    observer.current = new ResizeObserver(resize)
    observer.current.observe(body)
    const keyboard = (event: KeyboardEvent) => { if (event.key === 'Escape' && onEscape) { event.preventDefault(); onEscape() } }
    body.ownerDocument.addEventListener('keydown', keyboard)
    detach.current = () => body.ownerDocument.removeEventListener('keydown', keyboard)
    resize()
  }
  return <div className="picture-frame-wrap">
    <iframe ref={frame} title={title} className="picture-frame" style={{ height }} srcDoc={srcDoc}
      sandbox="allow-same-origin" referrerPolicy="no-referrer" onLoad={measure} />
    {!ready && <p className="picture-frame-hint">若图解未完整显示，可放大查看或查看代码。</p>}
  </div>
}

export function PictureTeach({ html, complete, pending }: { html: string; complete: boolean; pending: boolean }) {
  const [source, setSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [feedback, setFeedback] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  const prepared = useMemo(() => {
    if (!complete || !html.trim()) return null
    try {
      return pictureDocument(html)
    } catch { return null }
  }, [html, complete])
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2500)
    return () => window.clearTimeout(timer)
  }, [feedback])
  async function copy() {
    setFeedback('')
    try { await navigator.clipboard.writeText(html); setFeedback('源码已复制') }
    catch { setFeedback('复制失败，请在代码视图中选择并复制') }
  }
  const generating = !complete && pending
  const copied = feedback === '源码已复制'
  return <section className="picture-teach" aria-label={prepared?.title ?? '图解讲解'}>
    <div className="picture-toolbar">
      <span className="picture-label">{generating ? '正在生成图解' : prepared?.title ?? '图解讲解'}</span>
      <div className="picture-actions">
        <Button type="button" variant="ghost" size="sm" onClick={() => setSource(!source)} aria-pressed={source}>{source ? '预览' : '查看代码'}</Button>
        <Button type="button" variant="ghost" size="icon-sm" disabled={!html || generating} onClick={() => void copy()} aria-label={copied ? '源码已复制' : '复制图解源码'} title={copied ? '源码已复制' : '复制源码'} data-copy-state={copied ? 'copied' : 'idle'}>{copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}</Button>
        <Button ref={opener} type="button" variant="ghost" size="icon-sm" disabled={!prepared} onClick={() => setExpanded(true)} aria-label="放大图解" title="放大图解"><Expand data-icon="inline-start" /></Button>
      </div>
    </div>
    {source ? <pre className="picture-source" tabIndex={0} aria-label="图解 HTML 源码"><code>{html}</code></pre>
      : generating ? <div className="picture-placeholder" role="status"><LoaderCircle className="spinner" aria-hidden="true" />正在排版，完成后显示图解…</div>
        : prepared ? <PictureFrame {...prepared} />
          : <p className="picture-fallback" role="status">{!complete ? '图解未生成完整，可继续追问重新生成。' : '图解暂时无法预览，请查看代码或重新生成。'}</p>}
    {feedback && <p className={copied ? 'sr-only' : 'picture-feedback'} role="status">{feedback}</p>}
    <Dialog open={expanded} onOpenChange={setExpanded}>
      <DialogContent className="picture-dialog" onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus() }}>
        <DialogHeader>
          <DialogTitle>{prepared?.title ?? '图解讲解'}</DialogTitle>
          <DialogDescription>按 Esc 关闭，返回对话。</DialogDescription>
        </DialogHeader>
        <div className="picture-dialog-scroll">{prepared && <PictureFrame {...prepared} onEscape={() => setExpanded(false)} />}</div>
      </DialogContent>
    </Dialog>
  </section>
}
