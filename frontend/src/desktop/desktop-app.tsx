import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ChartNoAxesCombined, CircleAlert, FileSpreadsheet, Folder, Grid2X2, HardDrive, MessageCircle, PanelLeftClose, PanelLeftOpen, SquarePen, Store, X } from 'lucide-react'
import type { ChartPayload, DataContext, RangeRef, WorkbookSummary } from '../../../desktop/data-contract'
import type { DesktopAPI } from '../../../desktop/protocol'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel,
  SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
} from '@/components/ui/sidebar'
import { DiagnosisChat } from '@/components/workspace/diagnosis-chat'
import { Brand } from '@/components/workspace/navigation'
import { errorMessage } from '@/lib/errors'
import { ChartWorkspace } from './charts/chart-workspace'
import { DataWorkspace } from './data/data-workspace'
import { dividerTargetSize, usePanelWidth } from './use-panel-width'
import { useConversations } from './use-conversations'
import { ConversationNavigation } from './conversation-navigation'
import { WorkspacePicker } from './workspace-picker'
import './desktop-shell.css'

const pages = [
  { id: 'chat', label: '诊断对话', Icon: MessageCircle },
  { id: 'data', label: '经营数据', Icon: Grid2X2 },
  { id: 'charts', label: '分析图表', Icon: ChartNoAxesCombined },
] as const
type Page = typeof pages[number]['id']
const navigationPanelId = 'desktop-navigation'

function subscribeToWindowWidth(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

export function DesktopApp({ api }: { api: DesktopAPI }) {
  const chat = useConversations(api)
  const windowWidth = useSyncExternalStore(subscribeToWindowWidth, () => window.innerWidth)
  const navigationDefault = windowWidth <= 960 ? 190 : 248
  const navigationMax = Math.max(146, Math.min(320, Math.floor(windowWidth * 0.3)))
  const navigation = usePanelWidth(navigationPanelId, 'shop.layout.navigationWidth', navigationDefault)
  const [changedFiles, setChangedFiles] = useState<Set<string>>(() => new Set())
  const [sheetDirty, setSheetDirty] = useState(false)
  const [page, setPage] = useState<Page>('chat')
  const [library, setLibrary] = useState<WorkbookSummary[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [activeFileId, setActiveFileId] = useState<string | null>(null)
  const [locateRange, setLocateRange] = useState<RangeRef | null>(null)
  const [openChartId, setOpenChartId] = useState<string | null>(null)
  const [navigationHidden, setNavigationHidden] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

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
  const charts = chat.messages.flatMap((message, index) => (message.charts ?? []).map((chart) => ({
    chart, question: chat.messages[index - 1]?.role === 'user' ? chat.messages[index - 1].text : undefined,
  })))
  const selectedChart = charts.find(({ chart }) => chart.chartId === openChartId) ?? charts.at(-1)

  function openWorkbook(id: string) {
    if (id !== activeFileId && sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并切换工作簿？')) return
    setActiveFileId(id)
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

  function openChart(chart: ChartPayload) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并查看图表？')) return
    setOpenChartId(chart.chartId)
    setPage('charts')
  }

  function showSource(ref: RangeRef) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并定位数据？')) return
    setActiveFileId(ref.fileId)
    setLocateRange({ ...ref })
    setPage('data')
  }

  async function newConversation() {
    if (chat.sending || chat.restoring) return
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并新建对话？')) return
    if (await chat.reset()) { setPage('chat'); setPickerOpen(true); setOpenChartId(null) }
  }

  async function openConversation(id: string) {
    if (sheetDirty && !window.confirm('有尚未保存的修改，是否放弃修改并打开对话？')) return
    if (await chat.open(id)) { setPage('chat'); setPickerOpen(false); setOpenChartId(null) }
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); void newConversation() }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [chat.reset, chat.sending, chat.restoring, sheetDirty])

  const notice = chat.actionError || chat.workspace?.available === false ? <Alert variant="destructive">
    <CircleAlert aria-hidden="true" />
    <AlertTitle>{chat.workspace?.available === false ? '工作文件夹不可用' : '操作未完成'}</AlertTitle>
    <AlertDescription>
      <p>{chat.actionError ?? '请恢复原路径后重试。使用其他文件夹，请新建对话。'}</p>
      <Button type="button" variant="link" size="sm" disabled={chat.restoring || chat.sending} onClick={() => void chat.retryHistory()}>重新检查</Button>
    </AlertDescription>
  </Alert> : undefined

  const workspacePicker = chat.isDraft && !chat.historyError ? <WorkspacePicker workspace={chat.workspace} workspaces={chat.snapshot?.workspaces ?? []}
    disabled={chat.restoring || chat.sending} open={pickerOpen} onOpenChange={setPickerOpen} onSelect={chat.selectWorkspace} onPick={chat.pickWorkspace} /> : undefined

  const chatProps = {
    draft: chat.draft,
    onDraft: chat.setDraft,
    onCancel: chat.cancel,
    onRestore: chat.retryHistory,
    onRetry: (question: typeof chat.messages[number]) => chat.send(question.text, question.context),
    onOpenChart: openChart,
    describeContext,
    sending: chat.sending,
    restoring: chat.restoring,
    disabled: chat.restoring || !!chat.historyError || chat.sending || chat.workspace?.available === false,
    historyError: chat.historyError,
    notice,
  }

  return <ResizablePanelGroup className="desktop-shell" style={{ height: '100dvh' }}
    resizeTargetMinimumSize={dividerTargetSize} onLayoutChanged={navigation.saveWidth}>
    {!navigationHidden && <><ResizablePanel id={navigationPanelId} defaultSize={navigation.defaultSize} minSize="146px" maxSize={`${navigationMax}px`}
      groupResizeBehavior="preserve-pixel-size" style={{ overflow: 'hidden' }}>
      <SidebarProvider className="h-full min-h-0" style={{ '--sidebar-width': '100%' } as CSSProperties}>
        <Sidebar collapsible="none" className="desktop-sidebar">
          <SidebarHeader className="desktop-brand-header"><Brand /><Button type="button" variant="ghost" size="icon-sm" aria-label="收起侧栏" onClick={() => setNavigationHidden(true)}><PanelLeftClose /></Button></SidebarHeader>
          <Button type="button" variant="outline" className="desktop-new-conversation" disabled={chat.sending || chat.restoring} onClick={() => void newConversation()} aria-label="新对话">
            <SquarePen data-icon="inline-start" />新对话<kbd>Ctrl N</kbd>
          </Button>
          <SidebarGroup className="p-0">
            <nav className="desktop-nav" aria-label="工作区">
              <SidebarMenu>
                {pages.map(({ id, label, Icon }) => <SidebarMenuItem key={id}>
                  <SidebarMenuButton type="button" isActive={page === id} aria-current={page === id ? 'page' : undefined}
                    onClick={() => { if (id === page || !sheetDirty || window.confirm('有尚未保存的修改，是否放弃修改并离开？')) setPage(id) }}>
                    <Icon aria-hidden="true" /><span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>)}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
          <SidebarContent className="desktop-library">
            {chat.snapshot && <ConversationNavigation snapshot={chat.snapshot} disabled={chat.sending || chat.restoring} onOpen={(id) => void openConversation(id)} />}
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
            <p className="desktop-sidebar-note"><HardDrive size={15} aria-hidden="true" />文件存于本机</p>
          </SidebarFooter>
        </Sidebar>
      </SidebarProvider>
    </ResizablePanel>
    <ResizableHandle className="desktop-resize-handle" elementRef={navigation.handleRef} aria-label="调整导航栏宽度" disableDoubleClick /></>}
    <ResizablePanel className="desktop-pane" style={{ overflow: 'hidden' }}>
      {navigationHidden && page !== 'chat' && <div className="desktop-collapsed-navigation"><Button type="button" variant="ghost" size="sm" aria-label="展开侧栏" onClick={() => setNavigationHidden(false)}><PanelLeftOpen data-icon="inline-start" />展开侧栏</Button></div>}
      {page === 'chat' && <div className="desktop-chat-layout">
        <header className="workspace-header">
          <div className="desktop-chat-heading">
            {navigationHidden && <Button type="button" variant="ghost" size="icon-sm" aria-label="展开侧栏" onClick={() => setNavigationHidden(false)}><PanelLeftOpen /></Button>}
            <h1 className="workspace-title">{chat.snapshot?.current ? <Folder aria-hidden="true" /> : <MessageCircle aria-hidden="true" />}<span>{chat.snapshot?.current?.title ?? '新对话'}</span></h1>
          </div>
        </header>
        <DiagnosisChat key={chat.snapshot?.current?.id ?? 'draft'} {...chatProps} messages={chat.messages} onSend={(message) => chat.send(message)} composerContext={workspacePicker}
          welcome={<div className="welcome-copy">
            <div className="welcome-icon"><Store aria-hidden="true" /></div>
            <h2>今天，想弄清哪件事？</h2>
            <p>从店里的文件出发，把经营问题一步步看清楚。</p>
            <div className="desktop-suggestions"><Button variant="outline" size="sm" onClick={() => chat.setDraft('分析这周的销售变化，找出下降最多的商品。')}><ChartNoAxesCombined data-icon="inline-start" />分析销售变化</Button>
              <Button variant="outline" size="sm" onClick={() => chat.setDraft('把本月的经营数据整理成一份周报。')}><FileSpreadsheet data-icon="inline-start" />整理经营周报</Button></div>
          </div>}
        />
      </div>}
      {page === 'data' && <DataWorkspace data={api.data} workbook={workbook} hasUnsavedChanges={sheetDirty} libraryLoading={libraryLoading}
        locateRange={locateRange} onImported={afterImport} onDirtyChange={setSheetDirty}
        onSaved={(updated) => { setLibrary((files) => files.map((file) => file.fileId === updated.fileId ? updated : file)); setChangedFiles((files) => new Set([...files, updated.fileId])) }}
        windowWidth={windowWidth}
        renderAssistant={(selection, close) => <section className="desktop-data-assistant" aria-label="店知助手">
          <div className="desktop-assistant-heading">
            <h2><MessageCircle size={17} aria-hidden="true" />店知助手</h2>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭助手" onClick={close}><X size={16} /></Button>
          </div>
          <div className="desktop-assistant-context">
            <p>已引用数据</p>
            <span className="chat-context-label"><Grid2X2 size={13} aria-hidden="true" />{describeContext(selection)}</span>
          </div>
          <DiagnosisChat key={chat.snapshot?.current?.id ?? 'draft'} {...chatProps}
            messages={chat.messages.filter((message) => message.context?.fileId === selection.fileId)}
            onSend={(message) => chat.send(message, selection)}
            welcome={<div className="welcome-copy"><h2>想了解这段数据的什么？</h2><p>可以比较周期变化，或按表里已有的列拆分。</p></div>}
          />
        </section>}
      />}
      {page === 'charts' && <ChartWorkspace payload={selectedChart?.chart ?? null} sourceQuestion={selectedChart?.question}
        isStale={Boolean(selectedChart && selectedChart.chart.result.sources.some((ref) => {
          const current = library.find((file) => file.fileId === ref.fileId)?.revision
          const original = selectedChart.chart.result.revisions?.[ref.fileId]
          return current && (original ? original !== current : changedFiles.has(ref.fileId))
        }))}
        resolveSource={findSource} onLocateSource={showSource} onGoToData={() => setPage('data')} />}
    </ResizablePanel>
  </ResizablePanelGroup>
}
