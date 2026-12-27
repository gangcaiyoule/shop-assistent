import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { CalendarClock, ChartNoAxesCombined, CircleAlert, Dashboard, FileSpreadsheet, Grid2X2, MessageCircle, PanelRightClose, PanelRightOpen, SlidersHorizontal, SquarePen, Store, X } from '@/components/icons'
import type { ChartPayload, DataContext, RangeRef, WorkbookSummary } from '../../../desktop/data-contract'
import type { DesktopAPI } from '../../../desktop/protocol'
import type { OutputArtifact } from '../../../desktop/artifact-contract'
import type { TaskRun } from '../../../desktop/task-contract'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { appendReference, type ContextReference } from '../../../desktop/context-contract'
import { ContextReferences } from './context-references'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel,
  SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
} from '@/components/ui/sidebar'
import { DiagnosisChat } from '@/components/workspace/diagnosis-chat'
import { GeneratedArtifacts } from '@/components/workspace/generated-artifacts'
import { ChatAttachmentTray, ChatMessageAttachments, useChatAttachments } from '@/components/workspace/chat-attachments'
import { Brand } from '@/components/workspace/navigation'
import { errorMessage } from '@/lib/errors'
import { HomeWordmark } from './home-wordmark'
import heroWordmark from '@/assets/lantern-wordmark-hero.png'
import { ChartWorkspace } from './charts/chart-workspace'
import { DashboardWorkspace } from './dashboard/dashboard-workspace'
import { DataWorkspace } from './data/data-workspace'
import { DesktopTitlebar } from './desktop-titlebar'
import { dividerTargetSize, usePanelWidth } from './use-panel-width'
import { useConversations } from './use-conversations'
import { ConversationNavigation } from './conversation-navigation'
import { TasksWorkspace } from './tasks/tasks-workspace'
import { SettingsWorkspace } from './settings/settings-workspace'
import { useFeishu } from './settings/use-feishu'
import { XianyuWorkspace } from './xianyu/xianyu-workspace'
import { ChannelDock, ChannelTrace } from './channel-login-card'
import type { ChannelRecovery } from '../../../desktop/channel-recovery.mjs'
import type { UserQuestionCard } from '../../../desktop/user-question-contract.mjs'
import { ChatComposerControls } from './chat-composer-controls'
import { QuestionDock } from './question-dock'
import './desktop-shell.css'
import './question-dock.css'

const pages = [
  { id: 'dashboard', label: '仪表盘', Icon: Dashboard },
  { id: 'chat', label: '诊断对话', Icon: MessageCircle },
  { id: 'data', label: '经营数据', Icon: Grid2X2 },
  { id: 'charts', label: '分析图表', Icon: ChartNoAxesCombined },
  { id: 'tasks', label: '定时任务', Icon: CalendarClock },
  { id: 'xianyu', label: '闲鱼托管', Icon: Store },
] as const
const starterQuestions = ['这周哪些商品卖少了', '小红书渠道为什么掉了', '整理本周经营周报']
type Page = typeof pages[number]['id'] | 'settings'
const navigationPanelId = 'desktop-navigation'
const assistantPanelId = 'desktop-assistant-panel'
type ChartEntry = { chart: ChartPayload; question?: string; workspaceId?: string; artifacts?: OutputArtifact[] }

function subscribeToWindowWidth(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

export function DesktopApp({ api }: { api: DesktopAPI }) {
  const attachments = useChatAttachments(api.attachments)
  const submittedInputs = useRef<{ referenceIds: string[]; attachmentIds: string[] } | null>(null)
  const routingTaskChart = useRef(false)
  const [webEnabled, setWebEnabled] = useState(true)
  const windowWidth = useSyncExternalStore(subscribeToWindowWidth, () => window.innerWidth)
  const navigationDefault = windowWidth <= 960 ? 200 : 232
  const navigationMax = Math.max(146, Math.min(320, Math.floor(windowWidth * 0.3)))
  const navigation = usePanelWidth(navigationPanelId, 'shop.layout.navigationWidth', navigationDefault)
  const assistant = usePanelWidth(assistantPanelId, 'shop.layout.assistantWidth', 360)
  const [changedFiles, setChangedFiles] = useState<Set<string>>(() => new Set())
  const [sheetDirty, setSheetDirty] = useState(false)
  const [page, setPage] = useState<Page>('chat')
  const [library, setLibrary] = useState<WorkbookSummary[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [activeFileId, setActiveFileId] = useState<string | null>(null)
  const [chosenWorkbookId, setChosenWorkbookId] = useState<string | null>(null)
  const [locateRange, setLocateRange] = useState<RangeRef | null>(null)
  const [openedChart, setOpenedChart] = useState<ChartEntry | null>(null)
  const [taskCharts, setTaskCharts] = useState<ChartEntry[]>([])
  const [artifactLibrary, setArtifactLibrary] = useState<{ conversationId: string; artifacts: OutputArtifact[]; charts: ChartEntry[] } | null>(null)
  const [artifactLibraryError, setArtifactLibraryError] = useState<string | null>(null)
  const [navigationHidden, setNavigationHidden] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(() => { try { return localStorage.getItem('shop.layout.assistantOpen') === 'true' } catch { return false } })
  const [references, setReferences] = useState<ContextReference[]>([])
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState(0)
  const [dataEpoch, setDataEpoch] = useState(0)
  const chat = useConversations(api, { onAccepted: () => {
    const submitted = submittedInputs.current
    if (!submitted) return
    submittedInputs.current = null
    setReferences((previous) => previous.filter((reference) => !submitted.referenceIds.includes(reference.id)))
    attachments.markSentAndClear(submitted.attachmentIds)
    setReferenceError(null)
  } })
  const feishu = useFeishu(api.feishu)
  const assistantOverlay = windowWidth <= (navigationHidden ? 900 : 1100)
  const dockVisible = assistantOpen && page !== 'chat' && page !== 'settings'
  useEffect(() => { try { localStorage.setItem('shop.layout.assistantOpen', String(assistantOpen)) } catch { /* Keep the session preference. */ } }, [assistantOpen])

  useEffect(() => {
    let current = true
    setLibraryLoading(true)
    setLibraryError(null)
    api.data.listWorkbooks().then((result) => {
      if (!current) return
      if (!result.ok) throw new Error(result.error.message)
      setLibrary(result.data)
      setActiveFileId((id) => id && result.data.some((file) => file.fileId === id) ? id : result.data[0]?.fileId ?? null)
    }).catch((error) => {
      if (current) setLibraryError(errorMessage(error, '无法加载本机工作簿'))
    }).finally(() => {
      if (current) setLibraryLoading(false)
    })
    return () => { current = false }
  }, [api, loadAttempt])

  const workbook = library.find((file) => file.fileId === activeFileId) ?? null
  const conversationId = chat.snapshot?.current?.id
  const messageArtifacts = chat.messages.flatMap((message) => message.artifacts ?? [])
  const artifactRevision = messageArtifacts.map((artifact) => artifact.id).sort().join(',')
  const currentArtifactLibrary = artifactLibrary?.conversationId === conversationId ? artifactLibrary : null
  const conversationArtifacts = [...new Map([...(currentArtifactLibrary?.artifacts ?? []), ...messageArtifacts].map((artifact) => [artifact.id, artifact])).values()]
  const charts = [...new Map<string, ChartEntry>([
    ...chat.messages.flatMap((message, index) => (message.charts ?? []).map((chart): ChartEntry => ({ chart, workspaceId: chat.workspace?.id,
      question: chat.messages[index - 1]?.role === 'user' ? chat.messages[index - 1].text : undefined }))),
    ...(currentArtifactLibrary?.charts ?? []), ...taskCharts, ...(openedChart ? [openedChart] : []),
  ].map((entry) => [entry.chart.chartId, entry])).values()]
  const selectedChart = openedChart ?? charts.at(-1)

  useEffect(() => {
    let current = true
    setArtifactLibraryError(null)
    if (!api.artifacts || !conversationId) return
    const artifactsApi = api.artifacts
    void artifactsApi.list({ conversationId, workspaceId: chat.workspace?.id }).then(async (artifacts) => {
      if (current) setArtifactLibrary({ conversationId, artifacts, charts: [] })
      const loaded = await Promise.allSettled(artifacts.filter((artifact) => artifact.kind === 'chart').map(async (artifact): Promise<ChartEntry | null> => {
        const chart = await artifactsApi.chart(artifact.id)
        if (!chart) return null
        const index = chat.messages.findIndex((message) => message.artifacts?.some((item) => item.id === artifact.id))
        return { chart, workspaceId: artifact.scope.workspaceId, question: index > 0 && chat.messages[index - 1]?.role === 'user' ? chat.messages[index - 1].text : undefined }
      }))
      if (current) {
        setArtifactLibrary({ conversationId, artifacts, charts: loaded.flatMap((entry) => entry.status === 'fulfilled' && entry.value ? [entry.value] : []) })
        if (loaded.some((entry) => entry.status === 'rejected')) setArtifactLibraryError('部分历史图表暂不可用，其余生成文件仍可查看。')
      }
    }).catch((error) => { if (current) setArtifactLibraryError(errorMessage(error, '无法读取会话生成的文件。')) })
    return () => { current = false }
  }, [api.artifacts, conversationId, chat.workspace?.id, artifactRevision])

  function openWorkbook(id: string) {
    if (id !== activeFileId && sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并切换工作簿？')) return
    setActiveFileId(id)
    setChosenWorkbookId(id)
    setLocateRange(null)
    setPage('data')
  }

  function afterImport(imported: WorkbookSummary) {
    setLibrary((files) => [imported, ...files.filter((file) => file.fileId !== imported.fileId)])
    openWorkbook(imported.fileId)
  }

  function findSource(ref: DataContext) {
    const file = library.find((entry) => entry.fileId === ref.fileId)
    const sheet = file?.sheets.find((entry) => entry.sheetId === ref.sheetId)
    return file && sheet ? { fileName: file.fileName, sheetName: sheet.name } : undefined
  }

  function describeContext(context: DataContext) {
    const name = findSource(context)?.sheetName ?? '工作表'
    if (!context.range && context.rowCount !== undefined) return `${name} · ${context.filters?.length ? '筛选结果' : '全部数据'} · ${context.rowCount} 行`
    const label = context.range ? `${name}!${context.range}` : name
    return context.filters?.length ? `${label} · 已应用 ${context.filters.length} 个筛选条件` : label
  }

  function openChart(chart: ChartPayload, question?: string) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并查看图表？')) return
    if (sheetDirty) setDataEpoch((value) => value + 1)
    setTaskCharts([])
    setOpenedChart({ chart, question, workspaceId: chat.workspace?.id })
    setPage('charts')
    if (!assistantOverlay) setAssistantOpen(true)
  }

  function openTaskChart(chart: ChartPayload, run: TaskRun) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并查看图表？')) return
    if (sheetDirty) setDataEpoch((value) => value + 1)
    const entry = (payload: ChartPayload): ChartEntry => ({ chart: payload, question: `定时任务：${run.taskTitle}`, workspaceId: run.snapshot.workspaceId, artifacts: run.artifacts })
    setTaskCharts((run.charts ?? []).map(entry))
    setOpenedChart(entry(chart))
    setPage('charts')
    if (!assistantOverlay) setAssistantOpen(true)
  }

  async function askChart(reference: ContextReference) {
    if (selectedChart?.workspaceId && selectedChart.workspaceId !== chat.workspace?.id) {
      setAssistantOpen(true)
      if (chat.sending || chat.restoring) { setReferenceError('请等当前回复结束后，再分析任务图表。'); return }
      if (references.length || attachments.items.length) { setReferenceError('原对话还有未发送的引用或附件，请先发送或移除这些资料，再询问其他工作目录的图表。'); return }
      if (!chat.snapshot?.workspaces.some((workspace) => workspace.id === selectedChart.workspaceId && workspace.available)) { setReferenceError('这张任务图表的工作目录不可用，请先恢复原目录。'); return }
      if (!await chat.reset()) return
      attachments.clear(); setChosenWorkbookId(null); setReferences([]); setPickerOpen(false)
      if (!await chat.selectWorkspace(selectedChart.workspaceId)) return
      setReferences([reference]); setReferenceError(null)
      setFocusKey((value) => value + 1)
      return
    }
    askAssistant(reference)
  }

  function showSource(ref: RangeRef) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并定位数据？')) return
    if (sheetDirty) setDataEpoch((value) => value + 1)
    setActiveFileId(ref.fileId)
    setChosenWorkbookId(ref.fileId)
    setLocateRange({ ...ref })
    setPage('data')
  }

  async function newConversation() {
    if (chat.restoring) return
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并新建对话？')) return
    if (await chat.reset()) { setPage('chat'); setPickerOpen(false); setOpenedChart(null); setTaskCharts([]); setChosenWorkbookId(null); setReferences([]); attachments.clear(); setReferenceError(null); if (sheetDirty) setDataEpoch((value) => value + 1) }
  }

  async function openConversation(id: string) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并打开对话？')) return
    if (await chat.open(id)) { setPage('chat'); setPickerOpen(false); setOpenedChart(null); setTaskCharts([]); setChosenWorkbookId(null); setReferences([]); attachments.clear(); setReferenceError(null); if (sheetDirty) setDataEpoch((value) => value + 1) }
  }

  async function deleteConversation(id: string) {
    const wasCurrent = chat.snapshot?.current?.id === id
    const result = await chat.deleteConversation(id)
    if (result.ok && wasCurrent) {
      setPickerOpen(false); setOpenedChart(null); setTaskCharts([]); setChosenWorkbookId(null); setReferences([]); attachments.clear(); setReferenceError(null)
    }
    return result
  }

  function changePage(next: Page) {
    if (next === page) return
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并离开？')) return
    if (sheetDirty) setDataEpoch((value) => value + 1)
    setPage(next)
    if (next === 'charts' && !assistantOverlay) setAssistantOpen(true)
  }

  function askAssistant(reference: ContextReference) {
    if (routingTaskChart.current) { setReferenceError('正在切换图表的工作目录，请稍后再添加引用。'); return }
    const next = appendReference(references, reference)
    if (next.length > 32) setReferenceError('最多同时引用 32 段数据，请先移除不需要的引用。')
    else { setReferences(next); setReferenceError(null) }
    setAssistantOpen(true)
    setFocusKey((value) => value + 1)
  }

  function askTable(context: DataContext) {
    askAssistant({ id: crypto.randomUUID(), kind: 'table', context, revision: context.revision, label: describeContext(context) })
  }

  async function askTask(message: string, workspaceId?: string) {
    setAssistantOpen(true)
    if (chat.sending || chat.restoring) { setReferenceError('请等当前回复结束后，再分析任务结果。'); return }
    if (workspaceId && workspaceId !== chat.workspace?.id) {
      if (!await chat.reset()) return
      setReferences([]); attachments.clear(); setOpenedChart(null); setTaskCharts([]); setChosenWorkbookId(null); setPickerOpen(false)
      if (!await chat.selectWorkspace(workspaceId)) return
    }
    setReferenceError(null)
    chat.setDraft(message)
    setFocusKey((value) => value + 1)
  }

  const assistantToggle = <Button type="button" variant="ghost" size="icon-sm" aria-label={assistantOpen ? '关闭助手' : '打开助手'}
    aria-expanded={dockVisible} aria-controls="desktop-assistant" title={assistantOpen ? '关闭助手' : '打开助手'}
    onClick={() => { setAssistantOpen((open) => !open); setFocusKey((value) => value + 1) }}>
    {assistantOpen ? <PanelRightClose /> : <PanelRightOpen />}
  </Button>

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); void newConversation() }
      if ((event.ctrlKey || event.metaKey) && event.key === ',') { event.preventDefault(); changePage('settings') }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [chat.reset, chat.sending, chat.restoring, sheetDirty, page])

  const actionError = chat.actionError ?? (page === 'charts' ? artifactLibraryError : null)
  const notice = actionError || chat.workspace?.available === false ? <Alert variant="destructive">
    <CircleAlert aria-hidden="true" />
    <AlertTitle>{chat.workspace?.available === false ? '工作文件夹不可用' : '操作未完成'}</AlertTitle>
    <AlertDescription>
      <p>{actionError ?? '请恢复原路径后重试。使用其他文件夹，请新建对话。'}</p>
      <Button type="button" variant="link" size="sm" disabled={chat.restoring || chat.sending} onClick={() => void chat.retryHistory()}>重新检查</Button>
    </AlertDescription>
  </Alert> : undefined

  const composerToolsDisabled = chat.sending || chat.restoring
  const workspacePickerProps = chat.isDraft && !chat.historyError ? {
    workspace: chat.workspace,
    workspaces: chat.snapshot?.workspaces ?? [],
    disabled: composerToolsDisabled,
    open: pickerOpen,
    onOpenChange: setPickerOpen,
    onSelect: chat.selectWorkspace,
    onPick: chat.pickWorkspace,
  } : null

  // The dock shows the newest unanswered card per channel; answered cards leave one trace line instead.
  const latestChannelCards = new Map<string, ChannelRecovery>()
  for (const message of chat.messages) for (const card of message.channelRecoveries ?? []) latestChannelCards.set(card.source, card)
  const pendingChannelCards = [...latestChannelCards.values()].filter((card) => !card.submitted)
  let pendingQuestion: { runId: string; card: UserQuestionCard } | undefined
  for (const message of chat.messages) {
    if (message.role !== 'assistant' || !message.pending) continue
    const card = [...(message.userQuestions ?? [])].reverse().find((entry) => entry.state === 'waiting')
    if (card) pendingQuestion = { runId: message.id, card }
  }

  const chatProps = {
    composerActions: <><ChatComposerControls workspacePicker={workspacePickerProps} attachments={attachments} research={api.research}
      webEnabled={webEnabled} onWebChange={setWebEnabled} disabled={chat.restoring} toolsDisabled={composerToolsDisabled} />
      {chat.canPause && <Button type="button" size="sm" variant="ghost" disabled={chat.taskControlPending} onClick={() => void chat.taskControl('pause')}>暂停调研</Button>}
      {chat.pausing && <span role="status">正在暂停调研…</span>}
      {chat.cancelling && <span role="status">正在停止…</span>}
      {chat.paused && <>
        <Button type="button" size="sm" variant="secondary" disabled={chat.taskControlPending} onClick={() => void chat.taskControl('resume')}>继续调研</Button>
        <Button type="button" size="sm" variant="ghost" disabled={chat.taskControlPending} onClick={() => void chat.taskControl('cancelPaused')}>取消调研</Button>
      </>}
    </>,
    draft: chat.draft,
    onDraft: chat.setDraft,
    onCancel: chat.cancelling || chat.pausing ? undefined : chat.cancel,
    onSteer: async (message: string) => {
      if (attachments.items.length) { setReferenceError('中途引导暂不支持附件，请在本轮结束后发送附件。'); return false }
      if (routingTaskChart.current || chat.restoring) return false
      const submitted = structuredClone(references)
      const accepted = await chat.steer(message, submitted)
      if (accepted) {
        setReferences((current) => current.filter((ref) => !submitted.some((sent) => sent.id === ref.id)))
        setReferenceError(null)
      }
      return accepted
    },
    onRestore: chat.retryHistory,
    onRetry: (question: typeof chat.messages[number]) => { submittedInputs.current = null; return chat.send(question.text, question.context, question.options, question.attachments) },
    onOpenChart: openChart,
    onOpenResearch: api.research ? (refId: string) => api.research!.openReference(refId).then(() => undefined) : undefined,
    describeContext,
    sending: chat.sending,
    restoring: chat.restoring,
    disabled: chat.restoring || !!chat.historyError || chat.workspace?.available === false,
    historyError: chat.historyError,
    notice,
    focusKey,
    onSend: async (message: string) => {
      if (attachments.pending || routingTaskChart.current || chat.sending || chat.restoring) return
      if (page === 'charts' && selectedChart?.workspaceId && selectedChart.workspaceId !== chat.workspace?.id) {
        if (references.length || attachments.items.length) { setReferenceError('原对话还有未发送的引用或附件，请先发送或移除这些资料，再询问其他工作目录的图表。'); return }
        const targetWorkspaceId = selectedChart.workspaceId
        if (!chat.snapshot?.workspaces.some((workspace) => workspace.id === targetWorkspaceId && workspace.available)) { setReferenceError('这张任务图表的工作目录不可用，请先恢复原目录。'); return }
        const { chart } = selectedChart
        if (chart.result.rows.length > 2_000) { setReferenceError('这张任务图表的数据较多，请先选中需要分析的数据，再点击“询问助手”。'); return }
        const reference: ContextReference = { id: crypto.randomUUID(), kind: 'chart', chartId: chart.chartId, title: chart.spec.title,
          resultId: chart.result.resultId, columns: structuredClone(chart.result.columns), rows: structuredClone(chart.result.rows), sources: structuredClone(chart.result.sources),
          label: `${chart.spec.title} · ${chart.result.rows.length} 条数据` }
        routingTaskChart.current = true
        try {
          if (!await chat.reset()) return
          setChosenWorkbookId(null); setPickerOpen(false)
          chat.setDraft(message)
          if (!await chat.selectWorkspace(targetWorkspaceId)) return
          chat.setDraft(message); setReferences([reference]); setReferenceError(null)
          submittedInputs.current = { referenceIds: [reference.id], attachmentIds: [] }
          return chat.send(message, undefined, { references: [reference], workbookIds: [...new Set(chart.result.sources.map((source) => source.fileId))], webEnabled }, [])
        } finally { routingTaskChart.current = false }
      }
      const records = attachments.items.flatMap((item) => item.state === 'ready' && item.record ? [item.record] : [])
      const workbookIds = page === 'data' && workbook ? [workbook.fileId]
        : page === 'charts' && selectedChart && (!selectedChart.workspaceId || selectedChart.workspaceId === chat.workspace?.id) ? [...new Set(selectedChart.chart.result.sources.map((source) => source.fileId))]
        : chosenWorkbookId ? [chosenWorkbookId] : []
      submittedInputs.current = { referenceIds: references.map((reference) => reference.id), attachmentIds: records.map((record) => record.id) }
      return chat.send(message, undefined, {
        ...(references.length ? { references } : {}), ...(records.length ? { attachmentIds: records.map((record) => record.id) } : {}), ...(workbookIds.length ? { workbookIds } : {}), webEnabled,
      }, records)
    },
    composerAttachments: <><ContextReferences references={references} describeContext={describeContext} onRemove={(id) => { setReferences((items) => items.filter((item) => item.id !== id)); setReferenceError(null) }} />
      {referenceError && <p className="composer-error" role="alert">{referenceError}</p>}
      {(attachments.items.length > 0 || attachments.error) && <ChatAttachmentTray attachments={attachments} disabled={chat.sending || chat.restoring} />}</>,
    onPaste: (event: React.ClipboardEvent) => { if (!chat.sending && !chat.restoring) attachments.onPaste(event) },
    onDrop: (event: React.DragEvent) => { if (chat.sending || chat.restoring) event.preventDefault(); else attachments.onDrop(event) },
    sendBlocked: attachments.pending || chat.paused || chat.pausing || chat.cancelling,
    canSendEmpty: attachments.readyIds.length > 0 || references.length > 0,
    renderMessageAttachments: (message: typeof chat.messages[number]) => {
      if (message.role !== 'user') return null
      const records = message.attachments ?? attachments.items.flatMap((item) => item.record && message.options?.attachmentIds?.includes(item.record.id) ? [item.record] : [])
      return records.length ? <ChatMessageAttachments records={records} api={api.attachments} /> : null
    },
    renderMessageArtifacts: (message: typeof chat.messages[number]) => {
      if (message.role !== 'assistant' || !message.artifacts?.length || !api.artifacts) return null
      const index = chat.messages.findIndex((entry) => entry.id === message.id)
      const question = index > 0 && chat.messages[index - 1]?.role === 'user' ? chat.messages[index - 1].text : undefined
      return <GeneratedArtifacts artifacts={message.artifacts} api={api.artifacts} onOpenChart={(chart) => openChart(chart, question)} />
    },
    renderChannelRecoveries: (message: typeof chat.messages[number]) => message.channelRecoveries?.flatMap((card) =>
      card.submitted ? [<ChannelTrace key={card.id} card={card} />] : []),
    channelDock: api.research && pendingChannelCards.length > 0
      ? <ChannelDock cards={pendingChannelCards} api={api.research} onRespond={chat.respondChannel} disabled={chat.restoring || !!chat.historyError} />
      : undefined,
    questionDock: pendingQuestion
      ? <QuestionDock key={pendingQuestion.card.id} runId={pendingQuestion.runId} card={pendingQuestion.card} onSubmit={chat.answerQuestion} disabled={chat.restoring || !!chat.historyError} />
      : undefined,
  }

  const assistantContent = <section className="desktop-data-assistant" id="desktop-assistant" aria-label="Lantern 诊断">
    <div className="desktop-assistant-heading">
      <div><h2><MessageCircle size={17} aria-hidden="true" />Lantern 诊断</h2><p>{chat.snapshot?.current?.title ?? '新对话'}</p></div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="收起助手" onClick={() => setAssistantOpen(false)}><X /></Button>
    </div>
    <DiagnosisChat key={chat.snapshot?.current?.id ?? 'draft'} {...chatProps} messages={chat.messages}
      welcome={<div className="welcome-copy"><h2>从数据出发，接着聊</h2><p>选择表格或图表数据，再点“询问助手”。也可以直接输入问题。</p></div>} />
  </section>

  // Module pages draw their own header, so the title bar only names the conversation.
  const documentTitle = page === 'chat' ? chat.snapshot?.current?.title ?? '新对话' : ''

  return <div className="desktop-app" data-navigation={navigationHidden ? 'hidden' : 'visible'}>
  <DesktopTitlebar api={api} title={documentTitle} navigationHidden={navigationHidden}
    onToggleNavigation={() => setNavigationHidden((hidden) => !hidden)}
    assistantOpen={assistantOpen}
    onToggleAssistant={() => { setAssistantOpen((open) => !open); setFocusKey((value) => value + 1) }} />
  <ResizablePanelGroup className="desktop-shell" style={{ flex: 1, minHeight: 0 }}
    resizeTargetMinimumSize={dividerTargetSize} onLayoutChanged={navigation.saveWidth}>
    {!navigationHidden && <><ResizablePanel id={navigationPanelId} defaultSize={navigation.defaultSize} minSize="146px" maxSize={`${navigationMax}px`}
      groupResizeBehavior="preserve-pixel-size" style={{ overflow: 'hidden' }}>
      <SidebarProvider className="h-full min-h-0" style={{ '--sidebar-width': '100%' } as CSSProperties}>
        <Sidebar collapsible="none" className="desktop-sidebar">
          <SidebarHeader className="desktop-brand-header"><Brand /></SidebarHeader>
          <Button type="button" variant="outline" className="desktop-new-conversation" disabled={chat.restoring} onClick={() => void newConversation()} aria-label="新对话">
            <SquarePen data-icon="inline-start" />新对话<kbd>Ctrl N</kbd>
          </Button>
          <SidebarGroup className="p-0">
            <nav className="desktop-nav" aria-label="工作区">
              <SidebarMenu>
                {pages.filter(({ id }) => (id !== 'tasks' || api.tasks) && (id !== 'xianyu' || api.xianyuStore)).map(({ id, label, Icon }) => <SidebarMenuItem key={id}>
                  <SidebarMenuButton type="button" data-page={id} isActive={page === id} aria-current={page === id ? 'page' : undefined}
                    onClick={() => changePage(id)}>
                    <Icon aria-hidden="true" /><span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>)}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
          <SidebarContent className="desktop-library">
            {chat.snapshot && <ConversationNavigation snapshot={chat.snapshot} runningConversationIds={chat.runningConversationIds} disabled={chat.restoring}
              onOpen={(id) => void openConversation(id)} onRename={chat.renameConversation} onDelete={deleteConversation} onReorder={chat.reorderConversations} />}
            {page === 'data' && <SidebarGroup className="p-0" aria-labelledby="desktop-library-heading">
              <SidebarGroupLabel asChild><h2 id="desktop-library-heading">已导入文件</h2></SidebarGroupLabel>
              {libraryLoading && <p role="status">正在读取文件…</p>}
              {libraryError && <div className="desktop-library-error">
                <p role="alert">{libraryError}</p>
                <Button type="button" variant="link" size="sm" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>重试</Button>
              </div>}
              {!libraryLoading && !libraryError && library.length === 0 && <p>暂无工作簿</p>}
              <SidebarMenu>
                {library.map((file) => <SidebarMenuItem key={file.fileId}>
                  <SidebarMenuButton type="button" isActive={activeFileId === file.fileId} aria-pressed={activeFileId === file.fileId}
                    title={file.fileName} onClick={() => openWorkbook(file.fileId)}>
                    <FileSpreadsheet aria-hidden="true" /><span>{file.fileName}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>)}
              </SidebarMenu>
            </SidebarGroup>}
          </SidebarContent>
          <SidebarFooter className="p-0">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton type="button" data-page="settings" isActive={page === 'settings'} className="desktop-settings-entry"
                  aria-current={page === 'settings' ? 'page' : undefined} onClick={() => changePage('settings')}>
                  <SlidersHorizontal aria-hidden="true" /><span>设置</span>
                  {feishu.status?.state === 'connected' && <span className="desktop-settings-status" role="img" aria-label="飞书已连接" title="飞书已连接" />}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>
      </SidebarProvider>
    </ResizablePanel>
    <ResizableHandle className="desktop-resize-handle" elementRef={navigation.handleRef} aria-label="调整导航栏宽度" disableDoubleClick /></>}
    <ResizablePanel className="desktop-pane" style={{ overflow: 'hidden' }}>
      <ResizablePanelGroup className="desktop-content-panels" resizeTargetMinimumSize={dividerTargetSize} onLayoutChanged={assistant.saveWidth}>
      <ResizablePanel minSize={dockVisible && !assistantOverlay ? '360px' : undefined} className="desktop-module-pane" style={{ overflow: 'hidden' }}>
      {page === 'chat' && <div className="desktop-chat-layout">
        <HomeWordmark active={!chat.messages.length && !chat.restoring && !chat.historyError && !chat.sending} />
        <DiagnosisChat key={chat.snapshot?.current?.id ?? 'draft'} {...chatProps} messages={chat.messages}
          composerPlaceholder={chat.messages.length === 0 ? '问问店里的经营情况…' : undefined}
          welcome={<div className="chat-hero">
            <img className="chat-hero-mark" src={heroWordmark} alt="Lantern" width={204} height={72} />
            <h2>今天，店里怎么样？</h2>
            <p>我能看销量、找原因、整理经营周报，每个结论都会指出依据。</p>
            {!chatProps.disabled && <div className="chat-starters" role="group" aria-label="示例问题">
              {starterQuestions.map((question) => <button key={question} type="button" className="chat-starter" onClick={() => {
                chat.setDraft(question)
                setFocusKey((value) => value + 1)
              }}>{question}</button>)}
            </div>}
          </div>}
        />
      </div>}
      <div className="desktop-module" hidden={page !== 'data'}><DataWorkspace key={dataEpoch} data={api.data} workbook={workbook} hasUnsavedChanges={sheetDirty} libraryLoading={libraryLoading}
        locateRange={locateRange} onImported={afterImport} onDirtyChange={setSheetDirty}
        onSaved={(updated) => { setLibrary((files) => files.map((file) => file.fileId === updated.fileId ? updated : file)); setChangedFiles((files) => new Set([...files, updated.fileId])) }}
        active={page === 'data'} headerActions={assistantToggle} onAskAssistant={askTable}
      /></div>
      <div className="desktop-module" hidden={page !== 'dashboard'}><DashboardWorkspace data={api.data} research={api.research}
        active={page === 'dashboard'} headerActions={assistantToggle} onOpenData={() => changePage('data')} /></div>
      <div className="desktop-module" hidden={page !== 'charts'}><ChartWorkspace active={page === 'charts'} payload={selectedChart?.chart ?? null} sourceQuestion={selectedChart?.question}
        isStale={Boolean(selectedChart && selectedChart.chart.result.sources.some((ref) => {
          const current = library.find((file) => file.fileId === ref.fileId)?.revision
          const original = selectedChart.chart.result.revisions?.[ref.fileId]
          return current && (original ? original !== current : changedFiles.has(ref.fileId))
        }))}
        charts={charts} onChooseChart={(id) => { const entry = charts.find(({ chart }) => chart.chartId === id); if (entry) setOpenedChart(entry) }}
        resolveSource={findSource} onLocateSource={showSource} onGoToData={() => changePage('data')} headerActions={assistantToggle} onAskAssistant={(reference) => void askChart(reference)} /></div>
      {api.xianyuStore && <div className="desktop-module" hidden={page !== 'xianyu'}><XianyuWorkspace api={api.xianyuStore} active={page === 'xianyu'} headerActions={assistantToggle} /></div>}
      {api.tasks && <div className="desktop-module" hidden={page !== 'tasks'}><TasksWorkspace api={api.tasks}
        workspaces={chat.snapshot?.workspaces ?? []} defaultWorkspaceId={chat.workspace?.id ?? chat.snapshot?.draftWorkspaceId ?? 'default'}
        headerActions={assistantToggle} onAskAssistant={(message, workspaceId) => void askTask(message, workspaceId)} artifactApi={api.artifacts} onOpenChart={openTaskChart} /></div>}
      <div className="desktop-module" hidden={page !== 'settings'}><SettingsWorkspace
        status={feishu.status} busy={feishu.busy} error={feishu.error}
        workspaces={chat.snapshot?.workspaces ?? []}
        currentWorkspaceId={chat.workspace?.id ?? chat.snapshot?.draftWorkspaceId}
        onSave={feishu.save} onApprove={feishu.approve} onDismiss={feishu.dismiss} /></div>
      </ResizablePanel>
      {dockVisible && !assistantOverlay && <>
        <ResizableHandle className="desktop-resize-handle" elementRef={assistant.handleRef} aria-label="调整助手栏宽度" disableDoubleClick />
        <ResizablePanel id={assistantPanelId} defaultSize={assistant.defaultSize} minSize="280px" maxSize="600px" groupResizeBehavior="preserve-pixel-size" style={{ overflow: 'hidden' }}>
          {assistantContent}
        </ResizablePanel>
      </>}
      </ResizablePanelGroup>
      <Sheet open={dockVisible && assistantOverlay} onOpenChange={setAssistantOpen}>
        <SheetContent className="desktop-assistant-sheet" showCloseButton={false} aria-describedby="desktop-assistant-description">
          <SheetTitle className="sr-only">Lantern 诊断</SheetTitle>
          <SheetDescription id="desktop-assistant-description" className="sr-only">分析已引用的数据，或直接输入经营问题。</SheetDescription>
          {assistantContent}
        </SheetContent>
      </Sheet>
    </ResizablePanel>
  </ResizablePanelGroup>
  </div>
}
