import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Bell, CalendarClock, ChartNoAxesCombined, CheckCircle2, ChevronDown, Clock3, FileClock, Folder, Globe, History, LoaderCircle, MessageCircle, PauseCircle, Pencil, Play, Plus, RefreshCw, Square, Trash2, XCircle } from '@/components/icons'
import type { Workspace } from '../../../../desktop/chat-contract'
import type { DesktopTasks, TaskDefinition, TaskRun, TaskRunStatus } from '../../../../desktop/task-contract'
import type { DesktopArtifacts } from '../../../../desktop/artifact-contract'
import type { ChartPayload } from '../../../../desktop/data-contract'
import { scheduleLabel } from '../../../../desktop/scheduler/schedule'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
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
const isPending = (run: TaskRun) => run.status === 'queued' || run.status === 'running'

function dateLabel(value?: string, timezone?: string) {
  if (!value) return '暂无'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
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

function StatusBadge({ status }: { status: TaskRunStatus }) {
  const { label, Icon } = statuses[status]
  return <Badge variant={status === 'failed' ? 'destructive' : status === 'running' ? 'default' : 'outline'}><Icon aria-hidden="true" className={status === 'running' ? 'animate-spin motion-reduce:animate-none' : undefined} />{label}</Badge>
}

function taskQuestion(run: TaskRun) {
  const excerpt = run.output.length > 600 ? `${run.output.slice(0, 600)}\n（结果节选，完整内容见执行记录）` : run.output
  return `请分析这次定时任务的结果，并给出下一步建议。\n\n任务：${run.taskTitle}\n执行时间：${run.startedAt ?? run.scheduledAt}\n执行状态：${statuses[run.status].label}\n\n${excerpt}`.slice(0, 1000)
}

export function TasksWorkspace({ api, workspaces, defaultWorkspaceId, headerActions, onAskAssistant, artifactApi, onOpenChart }: TasksWorkspaceProps) {
  const [tasks, setTasks] = useState<TaskDefinition[]>([])
  const [runs, setRuns] = useState<TaskRun[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>({ kind: 'list' })
  const [filter, setFilter] = useState('all')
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

  const visible = tasks.filter((task) => filter === 'all' || (filter === 'enabled' ? task.enabled : !task.enabled))
  const selectedTask = view.kind !== 'list' && view.taskId ? tasks.find((task) => task.id === view.taskId) : undefined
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
              <div className="dianzhi-task-section-heading"><div><h1>{selectedTask ? selectedTask.title : '全部执行记录'}</h1><p>{selectedTask ? '查看每次执行的结果和工具过程。' : '查看各个任务的执行结果，包括已删除的任务。'}</p></div><Button type="button" variant="ghost" onClick={() => setView({ kind: 'list' })}><ArrowLeft data-icon="inline-start" />返回任务</Button></div>
              {history.length ? <div className="dianzhi-task-history">{history.map((run, index) => <RunRecord key={run.id} run={run} initialOpen={index === 0} workspaceName={workspaceName(run.snapshot.workspaceId)} busy={!!busy}
                canRetry={tasks.some((task) => task.id === run.taskId) && !runs.some((item) => item.taskId === run.taskId && isPending(item))}
                onCancel={() => void perform(`cancel:${run.id}`, () => api.cancel(run.id))}
                onRetry={() => void perform(`run:${run.taskId}`, () => api.runNow(run.taskId))}
                onAskAssistant={onAskAssistant} artifactApi={artifactApi} onOpenChart={onOpenChart} />)}</div>
                : <Empty><EmptyHeader><EmptyMedia variant="icon"><FileClock /></EmptyMedia><EmptyTitle>还没有执行记录</EmptyTitle><EmptyDescription>任务按计划执行或点击“立即运行”后，结果会保存在这里。</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="outline" onClick={() => setView({ kind: 'list' })}>返回任务</Button></EmptyContent></Empty>}
            </> : <>
              <div className="dianzhi-task-section-heading"><div><h1>安排助手的下一次工作</h1><p>按计划执行任务，完成后查看结果或接收通知。</p></div><div className="dianzhi-task-actions"><Button type="button" variant="outline" onClick={() => setView({ kind: 'history' })}><History data-icon="inline-start" />执行记录</Button><Button type="button" onClick={() => setView({ kind: 'edit' })}><Plus data-icon="inline-start" />新建任务</Button></div></div>
              {tasks.length > 0 && <div className="dianzhi-task-toolbar"><ToggleGroup type="single" value={filter} onValueChange={(value) => { if (value) setFilter(value) }} aria-label="筛选任务" size="sm"><ToggleGroupItem value="all">全部 {tasks.length}</ToggleGroupItem><ToggleGroupItem value="enabled">已启用 {tasks.filter((task) => task.enabled).length}</ToggleGroupItem><ToggleGroupItem value="paused">已暂停 {tasks.filter((task) => !task.enabled).length}</ToggleGroupItem></ToggleGroup><span>{visible.length} 个任务</span></div>}
              {!visible.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><CalendarClock /></EmptyMedia><EmptyTitle>{tasks.length ? '这里还没有任务' : '把需要重复做的工作交给助手'}</EmptyTitle><EmptyDescription>{tasks.length ? '试试其他筛选条件，或新建一个任务。' : '写下任务内容、选择工作目录，再设置执行时间。每次运行的结果都会单独保存。'}</EmptyDescription></EmptyHeader><EmptyContent><Button type="button" variant="outline" onClick={() => setView({ kind: 'edit' })}><Plus data-icon="inline-start" />新建任务</Button></EmptyContent></Empty>
                : <ul className="dianzhi-task-list">{visible.map((task) => {
                  const pendingRun = runs.find((run) => run.taskId === task.id && isPending(run))
                  const unavailable = !workspaces.some((workspace) => workspace.id === task.workspaceId && workspace.available)
                  return <li key={task.id} className="dianzhi-task-row">
                    <div className="dianzhi-task-row-top"><div className="dianzhi-task-row-title"><h2>{task.title}</h2>{pendingRun ? <StatusBadge status={pendingRun.status} /> : !task.enabled ? <Badge variant="secondary">已暂停</Badge> : task.schedule.kind === 'once' && !task.nextRunAt ? <Badge variant="outline">计划已执行</Badge> : <Badge variant="outline">已启用</Badge>}</div><Switch checked={task.enabled} onCheckedChange={(enabled) => void perform(`enable:${task.id}`, () => api.setEnabled(task.id, enabled))} disabled={!!busy} aria-label={`${task.enabled ? '暂停' : '启用'}任务：${task.title}`} /></div>
                    <p className="dianzhi-task-prompt-preview">{task.prompt}</p>
                    <div className="dianzhi-task-meta"><span><Clock3 aria-hidden="true" />{scheduleLabel(task.schedule)} · {task.timezone}</span><span><Folder aria-hidden="true" />{workspaceName(task.workspaceId)}{unavailable ? '（不可用）' : ''}</span>{task.webEnabled && <span><Globe aria-hidden="true" />可联网</span>}{task.notifyOnFinish && <span><Bell aria-hidden="true" />完成后通知</span>}</div>
                    <div className="dianzhi-task-row-footer"><div className="dianzhi-task-next">{task.enabled && task.nextRunAt ? <>下次执行 <time dateTime={task.nextRunAt}>{dateLabel(task.nextRunAt, task.timezone)}</time></> : task.enabled ? '单次计划已执行，可手动再次运行' : '自动执行已暂停'}{task.lastStatus && !pendingRun && <span>上次{statuses[task.lastStatus].label.replace(/^已/, '')}</span>}</div><div className="dianzhi-task-actions"><Button type="button" variant="ghost" size="sm" disabled={!!busy || !!pendingRun || unavailable} onClick={() => void perform(`run:${task.id}`, () => api.runNow(task.id))}><Play data-icon="inline-start" />立即运行</Button><Button type="button" variant="ghost" size="sm" onClick={() => setView({ kind: 'history', taskId: task.id })}><History data-icon="inline-start" />记录</Button><Button type="button" variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`编辑任务：${task.title}`} onClick={() => setView({ kind: 'edit', taskId: task.id })}><Pencil /></Button><Button type="button" variant="ghost" size="icon-sm" disabled={!!busy || !!pendingRun} aria-label={`删除任务：${task.title}`} onClick={() => { if (window.confirm(`删除任务“${task.title}”？已保存的执行记录会保留。`)) void perform(`remove:${task.id}`, () => api.remove(task.id)) }}><Trash2 /></Button></div></div>
                  </li>
                })}</ul>}
              <Separator />
              <p className="dianzhi-task-runtime-note"><Clock3 aria-hidden="true" />任务在应用运行时执行。电脑休眠或应用关闭期间错过的计划，下次启动最多补执行最近一次。正在聊天时，任务会等待空闲。</p>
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
  return <ToolTraceProvider><Collapsible className="dianzhi-task-run" open={open} onOpenChange={setOpen}>
    <div className="dianzhi-task-run-header"><div className="dianzhi-task-run-summary"><StatusBadge status={run.status} /><strong>{run.taskTitle}</strong><span>{run.trigger === 'manual' ? '手动执行' : '计划执行'} · {dateLabel(run.startedAt ?? run.scheduledAt, run.snapshot.timezone)}</span></div><CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>{open ? '收起详情' : '查看详情'}<ChevronDown data-icon="inline-end" className={open ? 'rotate-180' : undefined} /></CollapsibleTrigger></div>
    <CollapsibleContent>
      <div className="dianzhi-task-run-content">
        <dl className="dianzhi-task-run-times"><div><dt>计划时间</dt><dd>{dateLabel(run.scheduledAt, run.snapshot.timezone)}</dd></div><div><dt>开始时间</dt><dd>{dateLabel(run.startedAt, run.snapshot.timezone)}</dd></div><div><dt>完成时间</dt><dd>{dateLabel(run.finishedAt, run.snapshot.timezone)}</dd></div><div><dt>工作目录</dt><dd>{workspaceName}</dd></div></dl>
        <p className="dianzhi-task-run-request">{run.snapshot.prompt}</p>
        {run.error && <Alert variant={run.status === 'failed' ? 'destructive' : 'default'}><AlertTitle>{statuses[run.status].label}</AlertTitle><AlertDescription>{run.error}</AlertDescription></Alert>}
        {run.status === 'running' && <RunActivity run={run} />}
        {(run.output || run.tools.length > 0) && <div className="dianzhi-task-run-output" aria-label="任务执行过程"><AssistantParts message={{ id: run.id, role: 'assistant', text: run.output, tools: run.tools, parts: run.parts, pending: run.status === 'running' }} /></div>}
        {!run.output && !run.tools.length && !run.artifacts?.length && run.status !== 'running' && <p className="dianzhi-task-run-waiting" role="status">{run.status === 'queued' ? '等待空闲后执行。' : '本次执行没有返回文字结果。'}</p>}
        {artifactApi && run.artifacts?.length ? <GeneratedArtifacts artifacts={run.artifacts} api={artifactApi} onOpenChart={onOpenChart ? (chart) => onOpenChart(chart, run) : undefined} /> : null}
        {onOpenChart && run.charts?.filter((chart) => !artifactApi || !run.artifacts?.some((artifact) => artifact.kind === 'chart' && artifact.chartId === chart.chartId)).map((chart) => <Button key={chart.chartId} type="button" variant="outline" onClick={() => onOpenChart(chart, run)}><ChartNoAxesCombined data-icon="inline-start" />{chart.spec.title}</Button>)}
        {run.notificationError && <Alert><AlertTitle>桌面通知未发送</AlertTitle><AlertDescription>{run.notificationError} 执行结果已保存在这里。</AlertDescription></Alert>}
        <div className="dianzhi-task-actions">{isPending(run) ? <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}><Square data-icon="inline-start" />取消本次执行</Button> : <Button type="button" variant="outline" size="sm" disabled={busy || !canRetry} onClick={onRetry}><Play data-icon="inline-start" />再次运行</Button>}{run.output && onAskAssistant && <Button type="button" variant="outline" size="sm" onClick={() => onAskAssistant(taskQuestion(run), run.snapshot.workspaceId)}><MessageCircle data-icon="inline-start" />询问助手</Button>}</div>
      </div>
    </CollapsibleContent>
  </Collapsible></ToolTraceProvider>
}
