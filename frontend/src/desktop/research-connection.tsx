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
  not_configured: '待连接', unknown: '登录状态待检查', ready: '可用', needs_login: '需要登录',
  verification_required: '需要验证', rate_limited: '暂时限流', unavailable: '暂不可用',
}

export function ResearchConnection({ api, disabled, source, label = '调研渠道' }: { api?: DesktopResearch; disabled?: boolean; source?: ConnectedResearchSource; label?: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (!api) return null
  return <ResearchConnectionPopover api={api} open={open} onOpenChange={setOpen} anchorRef={trigger} initialSource={source}>
    <PopoverTrigger asChild><Button ref={trigger} type="button" variant="ghost" size="sm" className="research-trigger" aria-label={label} disabled={disabled}>
      <Telescope data-icon="inline-start" />{label}<ChevronDown className="research-caret" />
    </Button></PopoverTrigger>
  </ResearchConnectionPopover>
}

export function ResearchConnectionPopover({ api, open, onOpenChange, anchorRef, children, initialSource }: {
  api: DesktopResearch
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: RefObject<HTMLButtonElement | null>
  children?: ReactNode
  initialSource?: ConnectedResearchSource
}) {
  const [status, setStatus] = useState<ResearchStatus | null>(null)
  const [source, setSource] = useState<ConnectedResearchSource>(initialSource ?? 'xiaohongshu')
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
  const xhsMcp = source === 'xiaohongshu'
  useEffect(() => {
    if (!open || !xhsMcp || pending !== 'action') return
    let stopped = false, inFlight = false
    const timer = setInterval(() => {
      if (inFlight) return
      inFlight = true
      void api.status().then(result => { if (!stopped) setStatus(result) }).catch(() => undefined).finally(() => { inFlight = false })
    }, 1000)
    return () => { stopped = true; clearInterval(timer) }
  }, [api, open, pending, xhsMcp])
  const directBrowser = isPlaywrightSource(source) || xhsMcp
  const stale = !directBrowser && status?.daemonStale
  const channel = status?.channels.find((entry) => entry.source === source)
  const profiles = status?.profiles.filter((entry) => entry.connected) ?? []
  const bound = channel?.profileId
  const boundOnline = channel?.browserConnected ?? (directBrowser ? !!bound : profiles.some((entry) => entry.id === bound))
  const detecting = pending === 'detect'
  const firstSetup = channel?.state === 'not_configured' && !bound && (directBrowser || !profiles.length)
  const label = error ? (error.detectionTimeout ? '检测超时' : '操作未完成')
    : detecting ? '正在检测' : pending && xhsMcp ? '正在处理小红书连接…' : stale ? '连接服务待更新' : bound && !boundOnline ? (xhsMcp ? '服务待启动' : '浏览器未连接') : channel ? stateLabels[channel.state] : '待检测'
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
    {profile && profile.id === bound ? <p className="research-note">当前浏览器：{profile.label}</p> : <PopoverAction icon={<Plug />} label={bound ? '更换浏览器' : '连接此浏览器'} description={profile ? profile.label : '请先选择浏览器'}
      disabled={!!pending || !profile || profile.id === bound} trailing={profile && profile.id === bound ? <Check /> : undefined}
      onClick={() => { if (profile) void perform(() => api.bind(profile.id, source)) }} />}
  </div>
  const openBrowser = <PopoverAction icon={<Monitor />} label={xhsMcp ? '连接并扫码登录' : '打开专用浏览器'} description={xhsMcp ? '启动小红书服务并获取二维码，首次运行需要下载浏览器' : `前往${sourceLabel}登录或完成验证`}
    trailing={<ArrowUpRight />} disabled={!!pending} onClick={() => void perform(() => api.login(source))} />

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
          <CollapsibleTrigger className="research-guide-trigger">连接帮助</CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <p className="research-note">{xhsMcp ? '小红书使用独立 MCP 服务，无需浏览器扩展。点击连接后，用小红书 App 扫码；登录资料保存在本机。首次下载专用浏览器可能需要几分钟。' : directBrowser ? `打开${sourceLabel}专用 Chrome，由本人登录后回到店知查询。会话保存在本机，后续自动复用；过期后需要重新登录。` : `在专用 Chrome 安装 OpenCLI 扩展，由本人登录${sourceLabel}，再回到店知检测连接。各渠道分别绑定，登录资料保存在本机浏览器。`}</p>
          <p className="research-note">{source === 'bilibili' ? '开启联网后，可以搜索B站视频、读取简介、评论样本和可用字幕。字幕不代表画面理解，评论不代表全部观众。' : xhsMcp ? '开启联网后，可以调研笔记、发布图文或视频、回复评论。对外操作按你明确授权的任务执行，过程会在对话中显示。' : source === 'xianyu' ? '开启联网后，可以搜索闲鱼商品并读取详情。二手标价需结合成色、型号、运费和自提条件核对；暂不支持评价或留言。' : `开启联网后，可以查询${sourceLabel}商品、规格和评价。展示价需结合规格、优惠和配送条件核对，评价仅为网页已加载样本。`}</p>
          {!directBrowser && <PopoverAction icon={<ExternalLink />} label="安装浏览器扩展" disabled={!!pending} onClick={() => void perform(() => api.openBrowser('extension', source))} />}
        </CollapsibleContent>
      </Collapsible>
      {error && !error.detectionTimeout && <p className="research-note" role="alert">{error.message}</p>}
      {pending === 'action' && xhsMcp && <>
        <p className="research-note" role="status">{channel?.message || '正在准备小红书连接…'}</p>
        <PopoverAction icon={<Unplug />} label="取消连接" description="停止本次连接，可稍后重新连接" onClick={() => {
          void api.cancelConnection('xiaohongshu').then(setStatus).catch(failure => setError({ message: failure instanceof Error ? failure.message : '取消失败，请重试。', detectionTimeout: false }))
        }} />
      </>}
      {xhsMcp && channel?.loginQrCode && <div className="flex flex-col items-center gap-2" role="group" aria-label="小红书扫码登录">
        <img src={channel.loginQrCode} alt="使用小红书 App 扫码登录" width={192} height={192} className="max-w-full rounded-md" />
        <p className="research-note">用小红书 App 扫码后，点击检查登录状态。{channel.loginQrExpiresAt && ` 二维码约在 ${new Date(channel.loginQrExpiresAt).toLocaleTimeString('zh-CN')} 失效。`}</p>
      </div>}
      {stale && <PopoverAction icon={<RotateCw />} label="更新连接服务" disabled={!!pending}
        description="更新会短暂断开其他应用的浏览器连接，请等其他 OpenCLI 任务结束后操作" onClick={() => void perform(() => api.updateService())} />}
      {!error && channel && !stale && (bound || channel.state !== 'not_configured') && <p className="research-note">{channel.message}</p>}
      {bound && <p className="research-note">{xhsMcp ? (boundOnline ? '小红书 MCP 已连接' : '会话已保存，操作时启动服务') : boundOnline ? '浏览器已连接' : directBrowser ? '会话已保存，浏览器尚未打开' : '原绑定浏览器未连接，请先打开原浏览器'}{channel?.lastSuccessAt && ` · 最近查询成功：${new Date(channel.lastSuccessAt).toLocaleString('zh-CN')}`}</p>}
      {!directBrowser && status?.connectionMessage && <p className="research-note">{status.connectionMessage}</p>}
      {channel?.retryAfter && <p className="research-note">请在 {new Date(channel.retryAfter).toLocaleString('zh-CN')} 后重试。</p>}
      {bound && (boundOnline || xhsMcp) && <PopoverAction icon={detecting ? <LoaderCircle className="animate-spin" /> : <RotateCw />} label="检查登录状态" disabled={!!pending}
        description="在当前绑定的浏览器中检查平台登录，不执行调研"
        onClick={() => void perform(() => api.check(source), 'detect')} />}
      {(!bound || !boundOnline) && !directBrowser && <PopoverAction icon={<RotateCw />} label="刷新浏览器连接" disabled={!!pending}
        description="刷新扩展连接，不检查平台登录" onClick={() => void perform(() => api.prepare(source), 'detect')} />}
      {boundOnline ? <PopoverAction icon={<Monitor />} label={xhsMcp ? '重新获取登录二维码' : `打开${sourceLabel}登录`} description={xhsMcp ? '本人扫码登录，不读取其他浏览器账号' : '使用当前绑定的浏览器完成登录或验证'}
        trailing={<ArrowUpRight />} disabled={!!pending} onClick={() => void perform(() => api.login(source))} /> : openBrowser}
      {!bound && picker}
      {bound && <Collapsible open={manageOpen} onOpenChange={setManageOpen}>
        <CollapsibleTrigger className="research-manage">管理连接<ChevronDown size={14} /></CollapsibleTrigger>
        <CollapsibleContent>
          {picker}
          <PopoverAction icon={<Unplug />} label="断开渠道" description={`仅断开${sourceLabel}，保留浏览器登录资料`} disabled={!!pending} onClick={() => void perform(() => api.disconnect(source))} />
        </CollapsibleContent>
      </Collapsible>}
    </PopoverContent>
  </Popover>
}
