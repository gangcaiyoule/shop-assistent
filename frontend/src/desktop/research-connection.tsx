import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { CircleAlert, ExternalLink, LoaderCircle, RefreshCw, Telescope } from 'lucide-react'
import type { DesktopResearch, ResearchStatus } from '../../../desktop/research-contract'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function ResearchConnection({ api, disabled }: { api?: DesktopResearch; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!api) return null
  return <ResearchConnectionDialog api={api} open={open} onOpenChange={setOpen}
    trigger={<DialogTrigger asChild><Button type="button" variant="ghost" size="sm" aria-label="调研渠道" disabled={disabled}>
      <Telescope data-icon="inline-start" />调研渠道
    </Button></DialogTrigger>} />
}

export function ResearchConnectionDialog({ api, open, onOpenChange, trigger, returnFocusTo }: {
  api: DesktopResearch
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger?: ReactNode
  returnFocusTo?: RefObject<HTMLButtonElement | null>
}) {
  const [status, setStatus] = useState<ResearchStatus | null>(null)
  const [selected, setSelected] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function perform(operation: () => Promise<ResearchStatus | void>) {
    setPending(true)
    setError(null)
    try {
      const result = await operation()
      if (result) {
        setStatus(result)
        const channel = result.channels.find((entry) => entry.source === 'xiaohongshu')
        setSelected((previous) => channel?.profileId ?? (result.profiles.some((entry) => entry.id === previous && entry.connected) ? previous : ''))
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '无法读取调研渠道，请重试。'
      setError(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''))
    }
    finally { setPending(false) }
  }
  useEffect(() => {
    if (!open) return
    void perform(() => api.status())
  }, [open, api])
  const channel = status?.channels.find((entry) => entry.source === 'xiaohongshu')
  const connected = status?.profiles.filter((entry) => entry.connected) ?? []
  const stateLabels = { not_configured: '待连接', unknown: '待查询确认', ready: '可用', needs_login: '需要登录', verification_required: '需要验证', rate_limited: '暂时限流', unavailable: '暂不可用' } as const
  return <Dialog open={open} onOpenChange={onOpenChange}>
    {trigger}
    <DialogContent className="max-h-[85dvh] overflow-y-auto" onCloseAutoFocus={(event) => {
      if (!returnFocusTo?.current) return
      event.preventDefault()
      returnFocusTo.current.focus()
    }}>
      <DialogHeader>
        <DialogTitle>调研渠道</DialogTitle>
        <DialogDescription>连接小红书，查询笔记正文和评论。登录状态保留在本机浏览器，不需要复制 Cookie。</DialogDescription>
      </DialogHeader>
      {error && <Alert variant="destructive"><CircleAlert /><AlertTitle>操作未完成</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {status?.daemonStale && <Alert>
        <CircleAlert /><AlertTitle>连接服务需要更新</AlertTitle>
        <AlertDescription>
          <p>本机正在运行旧版 OpenCLI 服务。更新会短暂断开其他应用的浏览器连接，请等其他 OpenCLI 任务结束后点击。</p>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void perform(() => api.updateService())}>更新连接服务</Button>
        </AlertDescription>
      </Alert>}
      <div className="flex flex-col gap-2" aria-live="polite">
        <div className="flex items-center justify-between gap-3"><h3>小红书</h3><span className="text-sm text-muted-foreground">{channel ? stateLabels[channel.state] : '正在读取'}</span></div>
        <p className="text-sm text-muted-foreground">{channel?.message ?? '正在检查本机浏览器连接。'}</p>
        {channel?.retryAfter && <p className="text-sm text-muted-foreground">请在 {new Date(channel.retryAfter).toLocaleString('zh-CN')} 后重试。</p>}
      </div>
      <ol className="flex list-decimal flex-col gap-4 pl-5 text-sm">
        <li>
          <p>首次使用，在专用 Chrome 中安装 OpenCLI 浏览器扩展。</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" disabled={pending} onClick={() => void perform(() => api.openBrowser('extension'))}>
            <ExternalLink data-icon="inline-start" />安装浏览器扩展
          </Button>
        </li>
        <li>
          <p>打开小红书，由你本人登录。保持浏览器开启，再刷新连接。</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void perform(() => api.openBrowser('login'))}>打开专用浏览器</Button>
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void perform(() => api.prepare())}>
              {pending ? <LoaderCircle data-icon="inline-start" className="animate-spin" /> : <RefreshCw data-icon="inline-start" />}刷新连接
            </Button>
          </div>
        </li>
      </ol>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="research-profile">选择已连接的浏览器</FieldLabel>
          <Select value={selected || undefined} onValueChange={setSelected} disabled={pending || !connected.length}>
            <SelectTrigger id="research-profile" className="w-full"><SelectValue placeholder="安装扩展后刷新连接" /></SelectTrigger>
            <SelectContent><SelectGroup>{connected.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label} · {entry.id.slice(-8)}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <FieldDescription>只使用你选定的浏览器。连接成功不等于登录有效，实际查询会确认登录状态。</FieldDescription>
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending || !selected} onClick={() => void perform(() => api.bind(selected))}>连接此浏览器</Button>
        <Button type="button" variant="outline" disabled={pending || !channel?.profileId} onClick={() => void perform(() => api.login())}>登录或处理验证</Button>
        <Button type="button" variant="ghost" disabled={pending || !channel?.profileId} onClick={() => void perform(() => api.disconnect())}>断开渠道</Button>
      </div>
      <p className="text-sm text-muted-foreground">连接后点“登录或处理验证”，确认打开的是你要使用的账号。开启“联网”后，可直接询问小红书上的探店反馈。断开渠道不会清除浏览器中的登录资料。</p>
    </DialogContent>
  </Dialog>
}
