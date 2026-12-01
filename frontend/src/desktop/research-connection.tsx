import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUpRight, Check, ChevronDown, ExternalLink, LoaderCircle, Monitor, Plug, RotateCw, Telescope, Unplug } from '@/components/icons'
import type { DesktopResearch, ResearchState, ResearchStatus } from '../../../desktop/research-contract'
import { connectedResearchSources, sourceLabels, isPlaywrightSource, type ConnectedResearchSource } from '../../../desktop/research-sources'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverAction, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const stateLabels: Record<ResearchState, string> = {
  not_configured: '待连接', unknown: '浏览器已连接，登录待确认', ready: '可用', needs_login: '需要登录',
  verification_required: '需要验证', rate_limited: '暂时限流', unavailable: '暂不可用',
}

export function ResearchConnection({ api, disabled }: { api?: DesktopResearch; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (!api) return null
  return <ResearchConnectionPopover api={api} open={open} onOpenChange={setOpen} anchorRef={trigger}>
    <PopoverTrigger asChild><Button ref={trigger} type="button" variant="ghost" size="sm" className="research-trigger" aria-label="调研渠道" disabled={disabled}>
      <Telescope data-icon="inline-start" />调研渠道<ChevronDown className="research-caret" />
    </Button></PopoverTrigger>
  </ResearchConnectionPopover>
}

export function ResearchConnectionPopover({ api, open, onOpenChange, anchorRef, children }: {
  api: DesktopResearch
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: RefObject<HTMLButtonElement | null>
  children?: ReactNode
}) {
  const [status, setStatus] = useState<ResearchStatus | null>(null)
  const [source, setSource] = useState<ConnectedResearchSource>('xiaohongshu')
  const [chosenProfiles, setChosenProfiles] = useState<Partial<Record<ConnectedResearchSource, string>>>({})
  const [pending, setPending] = useState<'detect' | 'action' | null>(null)
  const [error, setError] = useState<{ message: string; detectionTimeout: boolean } | null>(null)
  const [guideOpen, setGuideOpen] = useState<boolean>()
  const [manageOpen, setManageOpen] = useState(false)
  const busy = useRef(false)
  const returnFocus = useRef(false)
  const profileSelectId = useId()
  // Align with the trigger horizontally and clear the entire draft, including attachments.
  const anchor = useMemo(() => ({ current: {
    get contextElement() { return anchorRef.current?.closest<HTMLElement>('[data-slot="input-group"]') ?? anchorRef.current ?? undefined },
    getBoundingClientRect() {
      const button = anchorRef.current?.getBoundingClientRect()
      const composer = this.contextElement?.getBoundingClientRect()
      return new DOMRect(button?.x, composer?.y, button?.width, composer?.height)
    },
  } }), [anchorRef])

  const perform = useCallback(async (operation: () => Promise<ResearchStatus | void>, kind: 'detect' | 'action' = 'action') => {
    if (busy.current) return
    busy.current = true
    setPending(kind)
    setError(null)
    if (kind === 'detect') setStatus(null)
    try {
      const result = await operation()
      if (result) setStatus(result)
    } catch (failure) {
      const message = (failure instanceof Error ? failure.message : '无法完成操作，请重试。')
        .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
      setError({ message, detectionTimeout: kind === 'detect' && /超时|timed?\s*out/i.test(message) })
    } finally {
      busy.current = false
      setPending(null)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setGuideOpen(undefined)
    setManageOpen(false)
    void perform(() => api.status(), 'detect')
  }, [api, open, perform])

  const sourceLabel = sourceLabels[source]
  const directBrowser = isPlaywrightSource(source)
  const stale = !directBrowser && status?.daemonStale
  const channel = status?.channels.find((entry) => entry.source === source)
  const profiles = status?.profiles.filter((entry) => entry.connected) ?? []
  const bound = channel?.profileId
  const boundOnline = directBrowser ? !!bound : profiles.some((entry) => entry.id === bound)
  const detecting = pending === 'detect'
  const firstSetup = channel?.state === 'not_configured' && !bound && (directBrowser || !profiles.length)
  const label = error ? (error.detectionTimeout ? '浏览器检测超时' : '操作未完成')
    : detecting ? '正在检测' : stale ? '连接服务待更新' : directBrowser && channel?.state === 'unknown' ? '会话已保存，登录待确认' : channel ? stateLabels[channel.state] : '待检测'
  const warning = Boolean(error || stale || ['needs_login', 'verification_required', 'rate_limited', 'unavailable'].includes(channel?.state ?? ''))
  const profile = profiles.find((entry) => entry.id === chosenProfiles[source])
    ?? profiles.find((entry) => entry.id === bound)
    ?? (profiles.length === 1 ? profiles[0] : undefined)
  const picker = !directBrowser && profiles.length > 0 && <div className="research-profiles">
    {profiles.length > 1 && <Field>
      <FieldLabel htmlFor={profileSelectId}>选择浏览器</FieldLabel>
      <Select value={profile?.id ?? ''} onValueChange={(id) => setChosenProfiles((previous) => ({ ...previous, [source]: id }))} disabled={!!pending}>
        <SelectTrigger id={profileSelectId} className="w-full"><SelectValue placeholder="选择要连接的浏览器" /></SelectTrigger>
        <SelectContent><SelectGroup>{profiles.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label} · {entry.id.slice(-8)}</SelectItem>)}</SelectGroup></SelectContent>
      </Select>
    </Field>}
    <PopoverAction icon={<Plug />} label="连接此浏览器" description={profile ? `${profile.label} · ${profile.id.slice(-8)}` : '请先选择浏览器'}
      disabled={!!pending || !profile || profile.id === bound} trailing={profile && profile.id === bound ? <Check /> : undefined}
      onClick={() => { if (profile) void perform(() => api.bind(profile.id, source)) }} />
  </div>
  const openBrowser = <PopoverAction icon={<Monitor />} label="打开专用浏览器" description={`前往${sourceLabel}登录或完成验证`}
    trailing={<ArrowUpRight />} disabled={!!pending} onClick={() => void perform(() => directBrowser ? api.login(source) : api.openBrowser('login', source))} />

  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverAnchor virtualRef={anchor} />
    {children}
    <PopoverContent layout="list" side="top" align="start" sideOffset={8} aria-label="调研渠道" className="research-popover"
      onEscapeKeyDown={() => { returnFocus.current = true }}
      onCloseAutoFocus={(event) => {
        if (returnFocus.current) {
          event.preventDefault()
          anchorRef.current?.focus()
          returnFocus.current = false
        }
      }}>
      <Collapsible open={guideOpen ?? (firstSetup && !error && !detecting)} onOpenChange={setGuideOpen}>
        <div className="research-header">
          <div className="research-status">
            <Select value={source} disabled={!!pending} onValueChange={(value) => {
              const next = connectedResearchSources.find((entry) => entry === value)
              if (!next) return
              setSource(next)
              setGuideOpen(undefined)
              setManageOpen(false)
              if (status) setError(null)
            }}>
              <SelectTrigger className="research-source" aria-label="选择调研渠道"><SelectValue /></SelectTrigger>
              <SelectContent position="popper" align="start"><SelectGroup>{connectedResearchSources.map((entry) =>
                <SelectItem key={entry} value={entry}>{sourceLabels[entry]}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
            <span aria-hidden="true">·</span><span role="status" data-warning={warning || undefined}>{label}</span>
          </div>
          <CollapsibleTrigger className="research-guide-trigger">首次连接指南</CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <p className="research-note">{directBrowser ? `打开${sourceLabel}专用 Chrome，由本人登录后回到店知查询。会话保存在本机，后续自动复用；过期后需要重新登录。` : `在专用 Chrome 安装 OpenCLI 扩展，由本人登录${sourceLabel}，再回到店知检测连接。各渠道分别绑定，登录资料保存在本机浏览器。`}</p>
          <p className="research-note">{source === 'bilibili' ? '开启联网后，可以搜索B站视频、读取简介、评论样本和可用字幕。字幕不代表画面理解，评论不代表全部观众。' : source === 'xiaohongshu' ? '开启联网后，可以查询小红书上的探店笔记和评论。' : source === 'xianyu' ? '开启联网后，可以搜索闲鱼商品并读取详情。二手标价需结合成色、型号、运费和自提条件核对；暂不支持评价或留言。' : `开启联网后，可以查询${sourceLabel}商品、规格和评价。展示价需结合规格、优惠和配送条件核对，评价仅为网页已加载样本。`}</p>
          {!directBrowser && <PopoverAction icon={<ExternalLink />} label="安装浏览器扩展" disabled={!!pending} onClick={() => void perform(() => api.openBrowser('extension', source))} />}
        </CollapsibleContent>
      </Collapsible>
      {error && !error.detectionTimeout && <p className="research-note" role="alert">{error.message}</p>}
      {stale && <PopoverAction icon={<RotateCw />} label="更新连接服务" disabled={!!pending}
        description="更新会短暂断开其他应用的浏览器连接，请等其他 OpenCLI 任务结束后操作" onClick={() => void perform(() => api.updateService())} />}
      {!error && channel && !stale && (bound || channel.state !== 'not_configured') && <p className="research-note">{channel.message}</p>}
      {!directBrowser && status?.connectionMessage && <p className="research-note">{status.connectionMessage}</p>}
      {channel?.retryAfter && <p className="research-note">请在 {new Date(channel.retryAfter).toLocaleString('zh-CN')} 后重试。</p>}
      <PopoverAction icon={detecting ? <LoaderCircle className="animate-spin" /> : <RotateCw />} label="重新检测" disabled={!!pending}
        description={detecting ? '正在检查专用浏览器连接' : '确认专用浏览器已打开，再试一次'}
        onClick={() => void perform(() => api.prepare(source), 'detect')} />
      {boundOnline ? <PopoverAction icon={<Monitor />} label="登录或处理验证" description={`在已连接的浏览器中打开${sourceLabel}`}
        trailing={<ArrowUpRight />} disabled={!!pending} onClick={() => void perform(() => api.login(source))} /> : openBrowser}
      {!bound && picker}
      {bound && <Collapsible open={manageOpen} onOpenChange={setManageOpen}>
        <CollapsibleTrigger className="research-manage">管理连接<ChevronDown size={14} /></CollapsibleTrigger>
        <CollapsibleContent>
          {picker}
          {boundOnline && !directBrowser && openBrowser}
          <PopoverAction icon={<Unplug />} label="断开渠道" description={`仅断开${sourceLabel}，保留浏览器登录资料`} disabled={!!pending} onClick={() => void perform(() => api.disconnect(source))} />
        </CollapsibleContent>
      </Collapsible>}
    </PopoverContent>
  </Popover>
}
