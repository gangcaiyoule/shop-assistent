import { useRef, useState, type ReactElement } from 'react'
import { Copy, Download, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorMessage } from '@/lib/errors'
import './image-preview.css'

export type ImageOperations = { onCopy?: () => Promise<void>; onDownload?: () => Promise<boolean> }

export function ImageActionMenu({ children, onCopy, onDownload }: ImageOperations & { children: ReactElement }) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null)
  async function act(operation: (() => Promise<boolean | void>) | undefined, success: string) {
    if (!operation || busy) return
    setBusy(true); setFeedback(null)
    try {
      const result = await operation()
      if (result !== false) setFeedback({ text: success, error: false })
    } catch (error) { setFeedback({ text: errorMessage(error, '图片操作失败，请重试。'), error: true }) }
    finally { setBusy(false) }
  }
  return <>
    <ContextMenu>
      <ContextMenuTrigger asChild onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        const bounds = event.currentTarget.getBoundingClientRect()
        event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 }))
      }}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="image-action-menu" aria-label="图片操作">
        <ContextMenuGroup>
        <ContextMenuItem disabled={busy || !onCopy} onSelect={() => void act(onCopy, '图片已复制。')}><Copy aria-hidden="true" />复制图片</ContextMenuItem>
        <ContextMenuItem disabled={busy || !onDownload} onSelect={() => void act(onDownload, '图片已下载。')}><Download aria-hidden="true" />下载图片</ContextMenuItem>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
    {feedback && <span className="image-action-feedback" role={feedback.error ? 'alert' : 'status'} data-error={feedback.error || undefined}>{feedback.text}</span>}
  </>
}

export function ImagePreview({ name, src, open, onOpenChange, opener, onError, onCopy, onDownload }: ImageOperations & {
  name: string; src: string; open: boolean; onOpenChange: (open: boolean) => void
  opener?: HTMLElement | null; onError?: () => void
}) {
  const surface = useRef<HTMLDivElement>(null)
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent showCloseButton={false} className="image-viewer" onCloseAutoFocus={(event) => { if (opener) { event.preventDefault(); opener.focus() } }}
      onOpenAutoFocus={(event) => { event.preventDefault(); surface.current?.focus() }}>
      <DialogHeader className="image-viewer-heading">
        <DialogTitle>{name}</DialogTitle>
        <DialogDescription>右键图片可复制或下载；按 Esc 关闭。</DialogDescription>
      </DialogHeader>
      <DialogClose asChild><Button type="button" variant="ghost" size="icon-sm" className="image-viewer-close" aria-label="关闭图片预览"><X aria-hidden="true" /></Button></DialogClose>
      <ImageActionMenu onCopy={onCopy} onDownload={onDownload}>
        <div ref={surface} className="image-viewer-canvas" tabIndex={0} role="group" aria-label={`图片操作 ${name}`}><img src={src} alt={name} onError={onError} /></div>
      </ImageActionMenu>
    </DialogContent>
  </Dialog>
}
