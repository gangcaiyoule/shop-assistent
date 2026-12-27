import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, CalendarClock, ChartNoAxesCombined, CheckCircle2, ChevronDown, CircleAlert, Clock3, FileClock, History, Info, LoaderCircle, MessageCircle, MoreHorizontal, PauseCircle, Pencil, Play, Plus, RefreshCw, Shield, Square, Trash2, XCircle } from '@/components/icons'
import type { Workspace } from '../../../../desktop/chat-contract'
import type { DesktopTasks, InventoryCheckResult, TaskDefinition, TaskRun, TaskRunStatus } from '../../../../desktop/task-contract'
import type { DesktopArtifacts } from '../../../../desktop/artifact-contract'
import type { ChartPayload } from '../../../../desktop/data-contract'
import { scheduleLabel } from '../../../../desktop/scheduler/schedule'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { AssistantParts } from '@/components/workspace/diagnosis-chat'
import { ToolTraceProvider } from '@/components/workspace/tool-trace'
import { GeneratedArtifacts } from '@/components/workspace/generated-artifacts'
import { errorMessage } from '@/lib/errors'
import { TaskEditor } from './task-editor'
import './tasks-workspace.css'

export type TasksWorkspaceProps = {
  api: DesktopTasks
  workspaces: Workspace[]
  defaultWorkspaceId: string
  headerActions?: ReactNode
  onAskAssistant?: (message: string, workspaceId?: string) => void
  artifactApi?: DesktopArtifacts
  onOpenChart?: (chart: ChartPayload, run: TaskRun) => void
}
type View = { kind: 'list' } | { kind: 'edit'; taskId?: string } | { kind: 'history'; taskId?: string }
const statuses: Record<TaskRunStatus, { label: string; Icon: typeof Clock3 }> = {
  queued: { label: '等待执行', Icon: Clock3 }, running: { label: '执行中', Icon: LoaderCircle },
  succeeded: { label: '已完成', Icon: CheckCircle2 }, failed: { label: '执行失败', Icon: XCircle },
  cancelled: { label: '已取消', Icon: Square }, interrupted: { label: '已中断', Icon: PauseCircle },
}
const checkStatuses: Record<TaskRunStatus, string> = {
  queued: '等待检查', running: '检查中', succeeded: '检查完成', failed: '检查失败', cancelled: '已取消', interrupted: '已中断',
}
const INVENTORY_ALERT_THRESHOLD_DAYS = 2
const isPending = (run: TaskRun) => run.status === 'queued' || run.status === 'running'
const isBuiltinTask = (task: TaskDefinition) => task.kind === 'builtin'
const isBuiltinRun = (run: TaskRun) => run.snapshot.kind === 'builtin' || run.snapshot.builtinId === 'inventory-shortage'
const runStatusLabel = (status: TaskRunStatus, builtin = false) => builtin ? checkStatuses[status] : statuses[status].label

function dateLabel(value?: string, timezone?: string) {
  if (!value) return '暂无'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
}

function shortDateLabel(value?: string) {
  if (!value) return ''
  const match = value.match(/^\d{4}-(\d{2})-(\d{2})$/)
  return match ? `${Number(match[1])}/${Number(match[2])}` : value
}

/** Read structured outcomes first, and keep older saved checks readable without rewriting disk history. */
function inventoryCheckOf(run?: TaskRun): InventoryCheckResult | undefined {
  if (!run) return undefined
  if (run.checkResult) return run.checkResult
  if (run.snapshot.builtinId !== 'inventory-shortage' || run.status !== 'succeeded') return undefined
  if (run.output.includes('没有包含「库存日报」的工作簿')) return { state: 'unavailable', count: 0, thresholdDays: INVENTORY_ALERT_THRESHOLD_DAYS, reason: 'missing_workbook' }
  if (run.output.includes('没有可用营业日期')) return { state: 'unavailable', count: 0, thresholdDays: INVENTORY_ALERT_THRESHOLD_DAYS, reason: 'missing_date' }
  const checkedDate = run.output.match(/数据日期：(\d{4}-\d{2}-\d{2})/)?.[1]
  const thresholdDays = Number(run.output.match(/预计可用天数\s*(?:小于|<)\s*(\d+(?:\.\d+)?)\s*天/)?.[1] ?? INVENTORY_ALERT_THRESHOLD_DAYS)
  if (run.output.includes('未发现原料缺货')) return { state: 'clear', count: 0, thresholdDays, checkedDate }
  const count = Number(run.output.match(/共 \*\*(\d+) 项\*\*/)?.[1])
  if (Number.isInteger(count) && count > 0) return { state: 'shortage', count, thresholdDays, checkedDate }
  return undefined
}

function checkSummary(run?: TaskRun, check?: InventoryCheckResult) {
  if (!run) return '尚未检查'
  if (run.status === 'queued') return '等待空闲后检查…'
  if (run.status === 'running') return '正在检查库存数据…'
  if (run.status === 'failed') return '上次检查失败'
  if (run.status === 'cancelled') return '上次检查已取消'
  if (run.status === 'interrupted') return '上次检查被中断'
  if (check?.state === 'clear') return '未发现异常'
  if (check?.state === 'shortage') return `发现 ${check.count} 项原料预计可用不足 ${check.thresholdDays} 天`
  if (check?.state === 'unavailable') return '未能读取库存数据'
  return '已完成检查'
}

function unavailableCopy(check: InventoryCheckResult) {
  if (check.reason === 'missing_workbook') return { title: '未找到包含「库存日报」的工作簿', description: '请先导入包含库存日报的经营数据，补充后可以立即检查。' }
  return { title: '库存日报没有可用的营业日期', description: '请补充营业日期后再检查，当前结果不代表库存正常。' }
}

function taskQuestion(run: TaskRun) {
  const excerpt = run.output.length > 600 ? `${run.output.slice(0, 600)}\n（结果节选，完整内容见执行记录）` : run.output
  if (isBuiltinRun(run)) return `请分析这次库存告警检查的结果，并给出下一步建议。\n\n告警：${run.taskTitle}\n检查时间：${run.startedAt ?? run.scheduledAt}\n检查状态：${checkStatuses[run.status]}\n\n${excerpt}`.slice(0, 1000)
  return `请分析这次定时任务的结果，并给出下一步建议。\n\n任务：${run.taskTitle}\n执行时间：${run.startedAt ?? run.scheduledAt}\n执行状态：${statuses[run.status].label}\n\n${excerpt}`.slice(0, 1000)
}

function RunActivity({ run }: { run: TaskRun }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const seconds = (at?: string) => Math.max(0, Math.floor((now - Date.parse(at ?? run.scheduledAt)) / 1000))
  const duration = (value: number) => value < 60 ? `${value} 秒` : `${Math.floor(value / 60)} 分 ${value % 60} 秒`
  const waiting = seconds(run.lastActivityAt ?? run.startedAt)
  const current = run.tools.filter((call) => call.result === undefined).at(-1)
  return <div className="dianzhi-task-run-activity">
    <p role="status">{current ? '正在等待工具返回结果，操作详情见下方' : run.lastActivityAt ? '正在等待助手的下一条进展，已有记录显示在下方' : '正在准备任务，等待助手返回第一条进展'}</p>
    <p className="dianzhi-task-run-waiting">已运行 {duration(seconds(run.startedAt))} · {run.lastActivityAt ? `最近进展在 ${duration(waiting)}前` : '尚未收到进展'}{waiting >= 60 ? '，暂未收到新的执行记录，可继续等待或取消本次执行。' : ''}</p>
  </div>
}

function StatusBadge({ status, builtin = false }: { status: TaskRunStatus; builtin?: boolean }) {
  const { Icon } = statuses[status]
  return <Badge variant={status === 'failed' ? 'destructive' : status === 'running' ? 'default' : 'outline'}><Icon aria-hidden="true" className={status === 'running' ? 'animate-spin motion-reduce:animate-none' : undefined} />{runStatusLabel(status, builtin)}</Badge>
}

function BuiltinAlertRow({ task, run, busy, onToggle, onRun, onHistory }: {
  task: TaskDefinition; run?: TaskRun; busy: boolean
  onToggle: (enabled: boolean) => void; onRun: () => void; onHistory: () => void
}) {
  const pending = !!run && isPending(run)
  const check = inventoryCheckOf(run)
  const paused = !task.enabled
  const activeAlert = !paused && run?.status === 'succeeded' && check?.state === 'shortage'
  const dataState = paused ? 'paused' : activeAlert ? 'shortage' : !paused && run?.status === 'failed' ? 'failed'
    : !paused && run?.status === 'succeeded' && check?.state === 'unavailable' ? 'unavailable' : pending ? 'running' : 'clear'
  const checkedAt = run?.finishedAt ?? run?.startedAt ?? run?.scheduledAt
  const unavailable = check?.state === 'unavailable' ? unavailableCopy(check) : undefined
  const quickLabel = pending ? run?.status === 'queued' ? '等待检查' : '检查中…' : '立即检查'
  let note: ReactNode = null
  if (!paused && run && !pending) {
    if (run.status === 'failed') note = <div className="dianzhi-task-note dianzhi-task-note-error" role="alert">
      <CircleAlert aria-hidden="true" /><span><strong>检查失败</strong>：{run.error ?? '库存检查没有完成，请稍后再试。'}</span>
    </div>
    else if (run.status === 'cancelled' || run.status === 'interrupted') note = <div className="dianzhi-task-note" role="status">
      <CircleAlert aria-hidden="true" /><span><strong>{checkStatuses[run.status]}</strong>：{run.error ?? (run.status === 'cancelled' ? '本次检查已取消，可以重新检查。' : '应用退出，本次检查被中断，可以重新检查。')}</span>
    </div>
    else if (run.status === 'succeeded' && check?.state === 'shortage') note = <div className="dianzhi-task-note dianzhi-task-note-warning" role="status">
      <CircleAlert aria-hidden="true" /><span>发现 {check.count} 项原料预计可用不足 {check.thresholdDays} 天</span>
      <Button type="button" variant="link" size="xs" className="dianzhi-task-inline-action" onClick={onHistory}>查看告警<ArrowRight aria-hidden="true" /></Button>
    </div>
    else if (run.status === 'succeeded' && unavailable) note = <div className="dianzhi-task-note" role="status">
      <Info aria-hidden="true" /><span>{unavailable.title}。{unavailable.description}</span>
    </div>
  }
  return <li className="dianzhi-task-row dianzhi-task-alert-row" data-state={dataState}>
    <span className="dianzhi-task-icon dianzhi-task-icon-builtin" aria-hidden="true"><Shield /></span>
    <div className="dianzhi-task-body">
      <div className="dianzhi-task-row-title">
        <h3>{task.title}</h3>
        <Badge variant="secondary" className="dianzhi-task-tag dianzhi-task-tag-builtin">内置</Badge>
        {paused && <Badge variant="secondary" className="dianzhi-task-tag">已暂停</Badge>}
      </div>
      {note ?? <p className="dianzhi-task-description">当「库存日报」中原料预计可用不足 {check?.thresholdDays ?? INVENTORY_ALERT_THRESHOLD_DAYS} 天时提醒你。</p>}
      <div className="dianzhi-task-meta">
        {paused ? <>
          <span>自动检查已暂停，不会检查库存或发送告警</span>
          {run ? <span>上次检查 <time dateTime={checkedAt}>{dateLabel(checkedAt, task.timezone)}</time>，{checkSummary(run, check)}</span> : <span>尚未检查</span>}
        </> : <>
          <span>{scheduleLabel(task.schedule)}检查一次</span>
          {pending && run ? <span>{checkSummary(run, check)}</span> : <>
            {run?.status === 'succeeded' && check?.state === 'shortage' && check.checkedDate && <span>数据日期 {shortDateLabel(check.checkedDate)}</span>}
            {run ? <span>上次检查 <time dateTime={checkedAt}>{dateLabel(checkedAt, task.timezone)}</time>{activeAlert ? null : `，${checkSummary(run, check)}`}</span> : <span>尚未检查</span>}
          </>}
          {task.nextRunAt && <span>下次检查 <time dateTime={task.nextRunAt}>{dateLabel(task.nextRunAt, task.timezone)}</time></span>}
        </>}
      </div>
    </div>
    <div className="dianzhi-task-controls">
      <Button type="button" variant="ghost" size="sm" className="dianzhi-task-quick" disabled={!!busy || pending} onClick={onRun}>
        {pending && run?.status === 'running' ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Play data-icon="inline-start" aria-hidden="true" />}{quickLabel}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="dianzhi-task-more" aria-label={`更多操作：${task.title}`}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6}><DropdownMenuItem onSelect={onHistory}><History aria-hidden="true" />检查记录</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <Switch checked={task.enabled} onCheckedChange={onToggle} disabled={!!busy} aria-label={`${task.enabled ? '暂停' : '恢复'}自动检查：${task.title}`} />
    </div>
  </li>
}

function PersonalTaskRow({ task, pendingRun, unavailable, busy, onToggle, onRun, onHistory, onEdit, onRemove }: {
  task: TaskDefinition; pendingRun?: TaskRun; unavailable: boolean; busy: boolean
  onToggle: (enabled: boolean) => void; onRun: () => void; onHistory: () => void; onEdit: () => void; onRemove: () => void
}) {
  const pendingStatus = pendingRun?.status
  const quickLabel = pendingStatus === 'queued' ? '等待运行' : pendingStatus === 'running' ? '运行中…' : '立即运行'
  return <li className="dianzhi-task-row dianzhi-task-personal-row">
    <span className="dianzhi-task-icon" aria-hidden="true"><Clock3 /></span>
    <div className="dianzhi-task-body">
      <div className="dianzhi-task-row-title">
        <h3>{task.title}</h3>
        {!pendingRun && (!task.enabled ? <Badge variant="secondary" className="dianzhi-task-tag">已暂停</Badge> : task.schedule.kind === 'once' && !task.nextRunAt ? <Badge variant="secondary" className="dianzhi-task-tag">计划已执行</Badge> : <Badge variant="secondary" className="dianzhi-task-tag">已启用</Badge>)}
      </div>
      <p className="dianzhi-task-description" title={task.prompt}>{task.prompt}</p>
      <div className="dianzhi-task-meta">
        <span>{scheduleLabel(task.schedule)} · {task.timezone}</span>
        {unavailable && <span className="dianzhi-task-meta-warning">工作目录不可用</span>}
        {task.enabled && task.nextRunAt && <span>下次执行 <time dateTime={task.nextRunAt}>{dateLabel(task.nextRunAt, task.timezone)}</time></span>}
        {task.notifyOnFinish && <span>完成后通知</span>}
        {task.lastStatus && !pendingRun && <span>上次{statuses[task.lastStatus].label.replace(/^已/, '')}</span>}
      </div>
    </div>
    <div className="dianzhi-task-controls">
      <Button type="button" variant="ghost" size="sm" className="dianzhi-task-quick" disabled={!!busy || !!pendingRun || unavailable} onClick={onRun}>
        {pendingStatus === 'running' ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Play data-icon="inline-start" aria-hidden="true" />}{quickLabel}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="dianzhi-task-more" aria-label={`更多操作：${task.title}`}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6}>
          <DropdownMenuItem onSelect={onHistory}><History aria-hidden="true" />记录</DropdownMenuItem>
          <DropdownMenuItem disabled={!!busy} onSelect={onEdit}><Pencil aria-hidden="true" />编辑任务</DropdownMenuItem>
          <DropdownMenuItem disabled={!!busy || !!pendingRun} className="dianzhi-task-menu-danger" onSelect={onRemove}><Trash2 aria-hidden="true" />删除任务</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Switch checked={task.enabled} onCheckedChange={onToggle} disabled={!!busy} aria-label={`${task.enabled ? '暂停' : '启用'}任务：${task.title}`} />
    </div>
  </li>
}

export function TasksWorkspace({ api, workspaces, defaultWorkspaceId, headerActions, onAskAssistant, artifactApi, onOpenChart }: TasksWorkspaceProps) {
  const [tasks, setTasks] = useState<TaskDefinition[]>([])
  const [runs, setRuns] = useState<TaskRun[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>({ kind: 'list' })
  const [busy, setBusy] = useState<string | null>(null)
  const updates = useRef(new Map<string, TaskRun>())
  const request = useRef(0)
  const mounted = useRef(true)
  const scroll = useRef<HTMLDivElement>(null)
  const viewKey = `${view.kind}:${'taskId' in view ? view.taskId ?? '' : ''}`
  useEffect(() => { scroll.current?.scrollTo({ top: 0 }) }, [viewKey])

  const reload = useCallback(async () => {
    const token = ++request.current
    try {
      const [definitions, history] = await Promise.all([api.list(), api.runs()])
      if (mounted.current && request.current === token) { setTasks(definitions); setRuns([...new Map([...history, ...updates.current.values()].map((run) => [run.id, run])).values()].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))) }
    } catch (cause) {
      if (mounted.current && request.current === token) setError(errorMessage(cause, '无法加载定时任务，请重试。'))
    } finally { if (mounted.current && request.current === token) setLoading(false) }
  }, [api])

  useEffect(() => {
    mounted.current = true; updates.current.clear(); setLoading(true)
    void reload()
    let queued = false
    const unsubscribe = api.onEvent((event) => {
      if (event.type === 'run') {
        updates.current.delete(event.run.id)
        updates.current.set(event.run.id, event.run)
        if (updates.current.size > 250) updates.current.delete(updates.current.keys().next().value!)
        if (mounted.current) setRuns((current) => [event.run, ...current.filter((run) => run.id !== event.run.id)].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)))
        return
      }
      if (queued) return
      queued = true
      queueMicrotask(() => { queued = false; if (mounted.current) void reload() })
    })
    return () => { mounted.current = false; request.current += 1; unsubscribe() }
  }, [api, reload])

  async function perform(key: string, action: () => Promise<unknown>) {
    if (busy) return
    setBusy(key); setError(null)
    try { await action(); await reload() }
    catch (cause) { if (mounted.current) setError(errorMessage(cause, '操作失败，请重试。')) }
    finally { if (mounted.current) setBusy(null) }
  }

  const builtinTasks = tasks.filter(isBuiltinTask)
  const personalTasks = tasks.filter((task) => !isBuiltinTask(task))
  const selectedTask = view.kind !== 'list' && view.taskId ? tasks.find((task) => task.id === view.taskId) : undefined
  const selectedBuiltin = !!selectedTask && isBuiltinTask(selectedTask)
  const history = view.kind === 'history' && view.taskId ? runs.filter((run) => run.taskId === view.taskId) : runs
  const workspaceName = (id: string) => workspaces.find((workspace) => workspace.id === id)?.name ?? '原工作目录'

  return <section className="dianzhi-tasks-workspace" aria-label="定时任务">
    <header className="dianzhi-tasks-header"><span><CalendarClock aria-hidden="true" />定时任务</span><div className="dianzhi-tasks-header-actions">{headerActions}</div></header>
    <div className="dianzhi-tasks-scroll" ref={scroll}>
      <div className="dianzhi-tasks-content">
        {error && <Alert variant="destructive"><XCircle aria-hidden="true" /><AlertTitle>定时任务操作失败</AlertTitle><AlertDescription><p>{error}</p><Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => { setError(null); void reload() }}><RefreshCw data-icon="inline-start" />重新加载</Button></AlertDescription></Alert>}
        {loading ? <div className="dianzhi-task-loading" aria-label="正在加载定时任务" role="status"><Skeleton className="h-8 w-48" /><Skeleton className="h-4 w-72 max-w-full" />{[0, 1, 2].map((key) => <Skeleton key={key} className="h-28 w-full" />)}</div>
          : view.kind === 'edit' ? view.taskId && !selectedTask
            ? <Alert><AlertTitle>这个任务已被删除</AlertTitle><AlertDescription><Button type="button" variant="outline" onClick={() => setView({ kind: 'list' })}>返回任务</Button></AlertDescription></Alert>
            : <TaskEditor key={view.taskId ?? 'new'} task={selectedTask} workspaces={workspaces} defaultWorkspaceId={defaultWorkspaceId}
              onBack={() => setView({ kind: 'list' })} onSave={async (value) => { await api.save(value); await reload(); if (mounted.current) { setError(null); setView({ kind: 'list' }) } }} />
            : view.kind === 'history' ? <>
              <div className="dianzhi-task-section-heading"><div><div className="dianzhi-task-heading-title"><h1>{selectedTask ? selectedTask.title : '全部执行记录'}</h1>{selectedBuiltin && <Badge variant="outline" className="dianzhi-alert-builtin-badge"><Shield aria-hidden="true" />系统内置</Badge>}</div><p>{selectedTask ? selectedBuiltin ? '系统直接按规则检查库存，每次结果都会保存在这里。' : '查看每次执行的结果和工具过程。' : '查看内置告警和定时任务的运行结果，包括已删除的任务。'}</p></div><Button type="button" variant="ghost" onClick={() => setView({ kind: 'list' })}><ArrowLeft data-icon="inline-start" />返回任务</Button></div>
              {history.length ? <div className="dianzhi-task-history">{history.map((run, index) => <RunRecord key={run.id} run={run} initialOpen={index === 0} workspaceName={workspaceName(run.snapshot.workspaceId)} busy={!!busy}
                canRetry={tasks.some((task) => task.id === run.taskId) && !runs.some((item) => item.taskId === run.taskId && isPending(item))}
                onCancel={() => void perform(`cancel:${run.id}`, () => api.cancel(run.id))}
                onRetry={() => void perform(`run:${run.taskId}`, () => api.runNow(run.taskId))}
                onAskAssistant={onAskAssistant} artifactApi={artifactApi} onOpenChart={onOpenChart} />)}</div>
                : <Empty><EmptyHeader><EmptyMedia variant="icon"><FileClock /></EmptyMedia><EmptyTitle>{selectedBuiltin ? '还没有检查记录' : '还没有执行记录'}</EmptyTitle><EmptyDescription>{selectedBuiltin ? '点击“立即检查”后，检查结果会保存在这里。' : '任务按计划执行或点击“立即运行”后，结果会保存在这里。'}</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="outline" onClick={() => setView({ kind: 'list' })}>返回任务</Button></EmptyContent></Empty>}
            </> : <>
              <div className="dianzhi-task-section-heading"><div><h1>告警与定时任务</h1><p>管理内置告警，以及交给助手按计划执行的任务。</p></div><div className="dianzhi-task-actions"><Button type="button" variant="outline" onClick={() => setView({ kind: 'history' })}><History data-icon="inline-start" />执行记录</Button><Button type="button" onClick={() => setView({ kind: 'edit' })}><Plus data-icon="inline-start" />新建定时任务</Button></div></div>
              {builtinTasks.length > 0 && <section className="dianzhi-task-group" aria-labelledby="dianzhi-builtin-alerts-heading">
                <h2 className="dianzhi-task-group-title" id="dianzhi-builtin-alerts-heading">内置告警</h2>
                <ul className="dianzhi-task-list">{builtinTasks.map((task) => {
                  const latestRun = runs.find((run) => run.taskId === task.id)
                  return <BuiltinAlertRow key={task.id} task={task} run={latestRun} busy={!!busy}
                    onToggle={(enabled) => void perform(`enable:${task.id}`, () => api.setEnabled(task.id, enabled))}
                    onRun={() => void perform(`run:${task.id}`, () => api.runNow(task.id))}
                    onHistory={() => setView({ kind: 'history', taskId: task.id })} />
                })}</ul>
              </section>}
              <section className="dianzhi-task-group" aria-labelledby="dianzhi-personal-tasks-heading">
                <h2 className="dianzhi-task-group-title" id="dianzhi-personal-tasks-heading">我的定时任务</h2>
                {!personalTasks.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><CalendarClock /></EmptyMedia><EmptyTitle>还没有自己的定时任务</EmptyTitle><EmptyDescription>把需要重复做的工作交给助手，按你的计划执行并汇报。</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="outline" onClick={() => setView({ kind: 'edit' })}><Plus data-icon="inline-start" />新建定时任务</Button></EmptyContent></Empty>
                  : <ul className="dianzhi-task-list">{personalTasks.map((task) => {
                    const pendingRun = runs.find((run) => run.taskId === task.id && isPending(run))
                    const unavailable = !workspaces.some((workspace) => workspace.id === task.workspaceId && workspace.available)
                    return <PersonalTaskRow key={task.id} task={task} pendingRun={pendingRun} unavailable={unavailable} busy={!!busy}
                      onToggle={(enabled) => void perform(`enable:${task.id}`, () => api.setEnabled(task.id, enabled))}
                      onRun={() => void perform(`run:${task.id}`, () => api.runNow(task.id))}
                      onHistory={() => setView({ kind: 'history', taskId: task.id })}
                      onEdit={() => setView({ kind: 'edit', taskId: task.id })}
                      onRemove={() => { if (window.confirm(`删除任务“${task.title}”？已保存的执行记录会保留。`)) void perform(`remove:${task.id}`, () => api.remove(task.id)) }} />
                  })}</ul>}
              </section>
              <p className="dianzhi-task-runtime-note"><Info aria-hidden="true" />告警检查和定时任务都在应用运行时进行；错过的计划或检查，下次启动最多补执行最近一次。正在聊天时，定时任务会等待空闲。</p>
            </>}
      </div>
    </div>
  </section>
}

function RunRecord({ run, initialOpen, workspaceName, busy, canRetry, onCancel, onRetry, onAskAssistant, artifactApi, onOpenChart }: {
  run: TaskRun; initialOpen: boolean; workspaceName: string; busy: boolean; canRetry: boolean
  onCancel: () => void; onRetry: () => void; onAskAssistant?: (message: string, workspaceId?: string) => void
  artifactApi?: DesktopArtifacts; onOpenChart?: (chart: ChartPayload, run: TaskRun) => void
}) {
  const [open, setOpen] = useState(initialOpen)
  const builtin = isBuiltinRun(run)
  const check = builtin ? inventoryCheckOf(run) : undefined
  const triggeredAt = run.startedAt ?? run.scheduledAt
  return <ToolTraceProvider><Collapsible className="dianzhi-task-run" open={open} onOpenChange={setOpen}>
    <div className="dianzhi-task-run-header"><div className="dianzhi-task-run-summary"><StatusBadge status={run.status} builtin={builtin} />{builtin && <Badge variant="outline" className="dianzhi-alert-builtin-badge"><Shield aria-hidden="true" />内置告警</Badge>}<strong>{run.taskTitle}</strong><span>{builtin ? run.trigger === 'manual' ? '手动检查' : '自动检查' : run.trigger === 'manual' ? '手动执行' : '计划执行'} · {dateLabel(triggeredAt, run.snapshot.timezone)}</span></div><CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>{open ? '收起详情' : '查看详情'}<ChevronDown data-icon="inline-end" className={open ? 'rotate-180' : undefined} /></CollapsibleTrigger></div>
    <CollapsibleContent>
      <div className="dianzhi-task-run-content">
        {builtin ? <dl className="dianzhi-task-run-times">
          <div><dt>{run.trigger === 'manual' ? '发起检查' : '计划检查'}</dt><dd>{dateLabel(run.scheduledAt, run.snapshot.timezone)}</dd></div>
          <div><dt>开始检查</dt><dd>{dateLabel(run.startedAt, run.snapshot.timezone)}</dd></div>
          <div><dt>完成检查</dt><dd>{dateLabel(run.finishedAt, run.snapshot.timezone)}</dd></div>
        </dl> : <dl className="dianzhi-task-run-times"><div><dt>计划时间</dt><dd>{dateLabel(run.scheduledAt, run.snapshot.timezone)}</dd></div><div><dt>开始时间</dt><dd>{dateLabel(run.startedAt, run.snapshot.timezone)}</dd></div><div><dt>完成时间</dt><dd>{dateLabel(run.finishedAt, run.snapshot.timezone)}</dd></div><div><dt>工作目录</dt><dd>{workspaceName}</dd></div></dl>}
        {builtin ? <div className="dianzhi-task-run-rule"><Shield aria-hidden="true" /><div><strong>检查规则</strong><p>当「库存日报」中原料预计可用不足 {check?.thresholdDays ?? INVENTORY_ALERT_THRESHOLD_DAYS} 天时提醒你。系统直接读取经营数据，不调用助手。</p></div></div> : <p className="dianzhi-task-run-request">{run.snapshot.prompt}</p>}
        {run.error && <Alert variant={run.status === 'failed' ? 'destructive' : 'default'}><AlertTitle>{runStatusLabel(run.status, builtin)}</AlertTitle><AlertDescription>{run.error}</AlertDescription></Alert>}
        {run.status === 'running' && (builtin ? <p className="dianzhi-task-run-waiting" role="status">正在检查库存数据…</p> : <RunActivity run={run} />)}
        {(run.output || run.tools.length > 0) && <div className="dianzhi-task-run-output" aria-label={builtin ? '检查结果' : '任务执行过程'}><AssistantParts message={{ id: run.id, role: 'assistant', text: run.output, tools: run.tools, parts: run.parts, pending: run.status === 'running' }} /></div>}
        {!run.output && !run.tools.length && !run.artifacts?.length && run.status !== 'running' && <p className="dianzhi-task-run-waiting" role="status">{run.status === 'queued' ? builtin ? '等待空闲后检查。' : '等待空闲后执行。' : builtin ? '本次检查没有返回文字结果。' : '本次执行没有返回文字结果。'}</p>}
        {artifactApi && run.artifacts?.length ? <GeneratedArtifacts artifacts={run.artifacts} api={artifactApi} onOpenChart={onOpenChart ? (chart) => onOpenChart(chart, run) : undefined} /> : null}
        {onOpenChart && run.charts?.filter((chart) => !artifactApi || !run.artifacts?.some((artifact) => artifact.kind === 'chart' && artifact.chartId === chart.chartId)).map((chart) => <Button key={chart.chartId} type="button" variant="outline" onClick={() => onOpenChart(chart, run)}><ChartNoAxesCombined data-icon="inline-start" />{chart.spec.title}</Button>)}
        {run.notificationError && <Alert><AlertTitle>桌面通知未发送</AlertTitle><AlertDescription>{run.notificationError}{builtin ? ' 检查结果已保存在这里。' : ' 执行结果已保存在这里。'}</AlertDescription></Alert>}
        <div className="dianzhi-task-actions">{isPending(run) ? <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}><Square data-icon="inline-start" />{builtin ? '取消本次检查' : '取消本次执行'}</Button> : <Button type="button" variant="outline" size="sm" disabled={busy || !canRetry} onClick={onRetry}><Play data-icon="inline-start" />{builtin ? '再次检查' : '再次运行'}</Button>}{run.output && onAskAssistant && <Button type="button" variant="outline" size="sm" onClick={() => onAskAssistant(taskQuestion(run), run.snapshot.workspaceId)}><MessageCircle data-icon="inline-start" />询问助手</Button>}</div>
      </div>
    </CollapsibleContent>
  </Collapsible></ToolTraceProvider>
}
