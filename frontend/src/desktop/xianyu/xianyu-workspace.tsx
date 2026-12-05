import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { DesktopXianyuStore, GudongCommand, GudongStatus } from '../../../../desktop/gudong-contract'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { CircleAlert, ExternalLink, HardDrive, LoaderCircle, PauseCircle, Play, RefreshCw, Store } from '@/components/icons'
import { errorMessage } from '@/lib/errors'
import './xianyu-workspace.css'

const labels = { 'not-installed': '尚未准备', stopped: '服务已停止', installing: '正在准备', starting: '正在启动', running: '工作台已就绪', error: '需要处理' }

/** Upstream sections the embedded workbench exposes. Everything else is dropped. */
type Section = 'dashboard' | 'online-im' | 'orders' | 'items' | 'auto-delivery' | 'cards' | 'accounts'
type TabId = 'overview' | 'reception' | 'orders' | 'items' | 'delivery' | 'accounts'

const tabs: ReadonlyArray<{ id: TabId; label: string; sections: readonly Section[] }> = [
  { id: 'overview', label: '概览', sections: ['dashboard'] },
  { id: 'reception', label: '接待', sections: ['online-im'] },
  { id: 'orders', label: '订单', sections: ['orders'] },
  { id: 'items', label: '商品', sections: ['items'] },
  { id: 'delivery', label: '交付', sections: ['auto-delivery', 'cards'] },
  { id: 'accounts', label: '账号', sections: ['accounts'] },
]

/** 交付把「规则」和「卡密」并成同一个岗位，用二级切换而不是再加一个 Tab。 */
const deliverySections: ReadonlyArray<{ id: Section; label: string }> = [
  { id: 'auto-delivery', label: '交付规则' },
  { id: 'cards', label: '卡券库存' },
]

const sectionTab = (section: Section): TabId => tabs.find((tab) => tab.sections.includes(section))?.id ?? 'overview'

export function XianyuWorkspace({ api, active, headerActions }: { api: DesktopXianyuStore; active: boolean; headerActions?: ReactNode }) {
  const [status, setStatus] = useState<GudongStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<TabId>('overview')
  const [section, setSection] = useState<Section>('dashboard')
  const mounted = useRef(true), polling = useRef(false), generation = useRef(0)
  const frame = useRef<HTMLIFrameElement | null>(null), ready = useRef(false), current = useRef<Section>('dashboard')
  const tabRefs = useRef(new Map<TabId, HTMLButtonElement>())
  const working = status?.state === 'installing' || status?.state === 'starting'
  const running = status?.state === 'running'

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++ } }, [])
  useEffect(() => { current.current = section }, [section])

  const reload = useCallback(async () => {
    if (polling.current) return
    polling.current = true
    const token = generation.current
    try {
      const next = await api.command({ method: 'status' })
      if (mounted.current && token === generation.current) setStatus(next)
    } catch (cause) {
      if (mounted.current && token === generation.current) setError(errorMessage(cause, '无法读取闲鱼服务状态。'))
    } finally { polling.current = false }
  }, [api])

  useEffect(() => {
    if (!active) return
    void reload()
    const timer = setInterval(() => void reload(), 2000)
    return () => clearInterval(timer)
  }, [active, reload])

  const command = useCallback(async (method: GudongCommand['method']) => {
    const token = ++generation.current
    setBusy(true); setError(null)
    try {
      const next = await api.command({ method })
      if (mounted.current && token === generation.current) {
        setStatus(next)
        if (next.sessionUrl) {
          const url = new URL(next.sessionUrl)
          if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/dianzhi/enter') throw new Error('本地工作台地址无效。')
          setFrameUrl(url.href)
        }
      }
    } catch (cause) {
      if (mounted.current && token === generation.current) setError(errorMessage(cause, '操作未完成，请重试。'))
    } finally { if (mounted.current && token === generation.current) setBusy(false) }
  }, [api])

  useEffect(() => {
    if (status?.state === 'running') void command('session')
    else { setFrameUrl(null); ready.current = false }
  }, [status?.state, command])

  const navigate = useCallback((next: Section) => {
    const target = frame.current?.contentWindow
    if (!target || !ready.current) return
    target.postMessage({ source: 'dianzhi', type: 'navigate', section: next }, '*')
  }, [])

  // The workbench reports when it mounted and which section it actually shows,
  // so the tab bar stays in sync even when upstream navigates by itself.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return
      const data = event.data as { source?: string; type?: string; section?: string } | null
      if (data?.source !== 'xianyu') return
      if (data.type === 'ready') {
        ready.current = true
        navigate(current.current)
      } else if (data.type === 'section' && tabs.some((entry) => entry.sections.includes(data.section as Section))) {
        const next = data.section as Section
        setSection(next)
        setTab(sectionTab(next))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [navigate])

  useEffect(() => {
    if (!running) return
    navigate(section)
  }, [running, section, navigate])

  function selectTab(next: TabId) {
    const target = tabs.find((entry) => entry.id === next)
    if (!target || !running) return
    setTab(next)
    setSection(target.sections[0])
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!running) return
    const index = tabs.findIndex((entry) => entry.id === tab)
    let next: TabId | undefined
    if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length].id
    else if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length].id
    else if (event.key === 'Home') next = tabs[0].id
    else if (event.key === 'End') next = tabs[tabs.length - 1].id
    if (!next) return
    event.preventDefault()
    selectTab(next)
    tabRefs.current.get(next)?.focus()
  }

  return <section className="xianyu-workspace" aria-label="闲鱼托管" data-state={status?.state ?? 'checking'}>
    <header className="xianyu-heading">
      <div className="xianyu-title-row">
        <h1>闲鱼托管</h1>
        <span className="xianyu-status" role="status"><i aria-hidden="true" />{status ? labels[status.state] : '正在检查'}</span>
        <div className="xianyu-head-actions">
          {running ? <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('session')}><RefreshCw data-icon="inline-start" />刷新工作台</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('openBrowser')}><ExternalLink data-icon="inline-start" />在浏览器打开</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('stop')}><PauseCircle data-icon="inline-start" />停止服务</Button>
          </> : working ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('stop')}>取消{status?.state === 'installing' ? '准备' : '启动'}</Button> : status?.installed ? <Button size="sm" disabled={busy} onClick={() => void command('start')}><Play data-icon="inline-start" />启动服务</Button> : null}
          {headerActions}
        </div>
      </div>
      <div className="xianyu-meta">
        <p>管理闲鱼账号、接待顾客，并按商品规则自动交付。</p>
        <span className="xianyu-service-message" role="status">{status?.message ?? '正在检查本机服务…'}</span>
      </div>
    </header>
    <nav className="xianyu-tabs" role="tablist" aria-label="闲鱼托管功能" data-disabled={!running}>
      {tabs.map((entry, index) => <span key={entry.id} className="xianyu-tab-slot" role="presentation">
        {index === 2 && <span className="xianyu-tab-divider" role="presentation" aria-hidden="true" />}
        <button ref={(element) => { if (element) tabRefs.current.set(entry.id, element); else tabRefs.current.delete(entry.id) }}
          type="button" role="tab" className="xianyu-tab" aria-selected={tab === entry.id}
          aria-controls={running ? 'xianyu-workbench' : undefined} tabIndex={tab === entry.id ? 0 : -1}
          disabled={!running} onClick={() => selectTab(entry.id)} onKeyDown={onTabKeyDown}>{entry.label}</button>
      </span>)}
    </nav>
    {error && <div className="xianyu-feedback"><Alert variant="destructive"><CircleAlert /><AlertTitle>操作未完成</AlertTitle><AlertDescription>{error}</AlertDescription></Alert></div>}
    {running && frameUrl
      ? <div className="xianyu-workbench" id="xianyu-workbench">
        {tab === 'delivery' && <div className="xianyu-subnav" role="group" aria-label="交付视图">
          {deliverySections.map((entry) => <button key={entry.id} type="button" className="xianyu-subtab"
            aria-pressed={section === entry.id} onClick={() => setSection(entry.id)}>{entry.label}</button>)}
        </div>}
        <iframe ref={frame} className="xianyu-engine-frame" title="闲鱼账号、回复与发货工作台" src={frameUrl}
          onLoad={() => { ready.current = true; navigate(current.current) }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" referrerPolicy="no-referrer" />
      </div>
      : !status ? <div className="xianyu-loading"><Skeleton className="h-12 w-64" /><Skeleton className="h-40 w-full" /></div> : <Empty>
        <EmptyHeader><EmptyMedia variant="icon">{working ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Store />}</EmptyMedia>
          <EmptyTitle>{working ? status.state === 'installing' ? '正在准备闲鱼工作台' : '正在启动闲鱼工作台' : status.state === 'error' ? '闲鱼服务需要重新检查' : '让店铺接待和交付在这里继续'}</EmptyTitle>
          <EmptyDescription>{working ? '首次准备会下载独立运行环境和登录浏览器，你可以继续使用店知的其他功能。' : '首次使用先准备本机服务。启动后，在账号管理中扫码登录，再为商品确认回复与交付规则。原托管资料保留在本机。'}</EmptyDescription>
        </EmptyHeader>
        {!working && <EmptyContent><Button disabled={busy} onClick={() => void command(status.installed ? 'start' : 'prepare')}>{busy && <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />}{status.installed ? '启动闲鱼服务' : '准备闲鱼服务'}</Button>{status.state === 'error' && <Button variant="outline" disabled={busy} onClick={() => void command('prepare')}>重新准备运行环境</Button>}</EmptyContent>}
        {running && <Button variant="outline" disabled={busy} onClick={() => void command('session')}>重新打开工作台</Button>}
      </Empty>}
    <footer className="xianyu-footer"><span><HardDrive aria-hidden="true" />本机运行 · 停止服务后不再自动回复或发货</span><a href="https://github.com/GuDong2003/xianyu-auto-reply-fix" target="_blank" rel="noreferrer">GuDong2003 · AGPL-3.0{status ? ' · ' + status.version : ''}</a></footer>
  </section>
}
