import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { DesktopXianyuStore, GudongCommand, GudongStatus } from '../../../../desktop/gudong-contract'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { CircleAlert, ExternalLink, HardDrive, LoaderCircle, PauseCircle, Play, RefreshCw, Store } from '@/components/icons'
import { errorMessage } from '@/lib/errors'
import './xianyu-workspace.css'

const labels = { 'not-installed': '尚未准备', stopped: '服务已停止', installing: '正在准备', starting: '正在启动', running: '工作台已就绪', error: '需要处理' }

export function XianyuWorkspace({ api, active, headerActions }: { api: DesktopXianyuStore; active: boolean; headerActions?: ReactNode }) {
  const [status, setStatus] = useState<GudongStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true), polling = useRef(false), generation = useRef(0)
  const working = status?.state === 'installing' || status?.state === 'starting'
  const running = status?.state === 'running'
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++ } }, [])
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
    else setFrameUrl(null)
  }, [status?.state, command])
  return <section className="xianyu-workspace" aria-label="闲鱼托管">
    <header className="xianyu-heading">
      <div className="xianyu-title-row"><div className="xianyu-title"><h1>闲鱼托管</h1><Badge variant={running ? 'default' : 'secondary'}>{status ? labels[status.state] : '正在检查'}</Badge></div>{headerActions}</div>
      <p>管理闲鱼账号、接待顾客，并按商品规则自动交付。</p>
      <div className="xianyu-toolbar"><span className="xianyu-service-message" role="status">{status?.message ?? '正在检查本机服务…'}</span><div className="xianyu-actions">
        {running ? <>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('session')}><RefreshCw data-icon="inline-start" />刷新工作台</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('openBrowser')}><ExternalLink data-icon="inline-start" />在浏览器打开</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('stop')}><PauseCircle data-icon="inline-start" />停止服务</Button>
        </> : working ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void command('stop')}>取消{status?.state === 'installing' ? '准备' : '启动'}</Button> : status?.installed ? <Button size="sm" disabled={busy} onClick={() => void command('start')}><Play data-icon="inline-start" />启动服务</Button> : null}
      </div></div>
    </header>
    {error && <div className="xianyu-feedback"><Alert variant="destructive"><CircleAlert /><AlertTitle>操作未完成</AlertTitle><AlertDescription>{error}</AlertDescription></Alert></div>}
    {running && frameUrl ? <iframe className="xianyu-engine-frame" title="闲鱼账号、回复与发货工作台" src={frameUrl} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" referrerPolicy="no-referrer" /> : !status ? <div className="xianyu-loading"><Skeleton className="h-12 w-64" /><Skeleton className="h-40 w-full" /></div> : <Empty>
      <EmptyHeader><EmptyMedia variant="icon">{working ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Store />}</EmptyMedia>
        <EmptyTitle>{working ? status.state === 'installing' ? '正在准备闲鱼工作台' : '正在启动闲鱼工作台' : running ? '正在打开工作台' : status.state === 'error' ? '闲鱼服务需要重新检查' : '让店铺接待和交付在这里继续'}</EmptyTitle>
        <EmptyDescription>{working ? '首次准备会下载独立运行环境和登录浏览器，你可以继续使用店知的其他功能。' : running ? '正在建立本机工作台会话。' : '首次使用先准备本机服务。启动后，在账号管理中扫码登录，再配置 AI 回复和自动发货规则。原托管资料保留在本机。'}</EmptyDescription>
      </EmptyHeader>
      {!working && !running && <EmptyContent><Button disabled={busy} onClick={() => void command(status.installed ? 'start' : 'prepare')}>{busy && <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />}{status.installed ? '启动闲鱼服务' : '准备闲鱼服务'}</Button>{status.state === 'error' && <Button variant="outline" disabled={busy} onClick={() => void command('prepare')}>重新准备运行环境</Button>}</EmptyContent>}
      {running && <Button variant="outline" disabled={busy} onClick={() => void command('session')}>重新打开工作台</Button>}
    </Empty>}
    <footer className="xianyu-footer"><span><HardDrive aria-hidden="true" />本机运行 · 停止服务后不再自动回复或发货</span><a href="https://github.com/GuDong2003/xianyu-auto-reply-fix" target="_blank" rel="noreferrer">GuDong2003 · AGPL-3.0{status ? ' · ' + status.version : ''}</a></footer>
  </section>
}
