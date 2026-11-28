import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ChartNoAxesCombined, FileSpreadsheet, Grid2X2, HardDrive, MessageCircle, MessageCircleDashed, SquarePen, X } from 'lucide-react'
import type { ChartPayload, DataContext, RangeRef, WorkbookSummary } from '../../../desktop/data-contract'
import type { DesktopAPI } from '../../../desktop/protocol'
import { Button } from '@/components/ui/button'
import { DiagnosisChat } from '@/components/workspace/diagnosis-chat'
import { Brand } from '@/components/workspace/navigation'
import { errorMessage } from '@/lib/errors'
import { ChartWorkspace } from './charts/chart-workspace'
import { DataWorkspace } from './data/data-workspace'
import { PanelDivider, panelDividerWidth, usePanelWidth } from './panel-divider'
import { useDesktopChat } from './use-desktop-chat'
import './desktop-shell.css'

const pages = [
  { id: 'chat', label: '诊断对话', Icon: MessageCircle },
  { id: 'data', label: '经营数据', Icon: Grid2X2 },
  { id: 'charts', label: '分析图表', Icon: ChartNoAxesCombined },
] as const
type Page = typeof pages[number]['id']

function subscribeToWindowWidth(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

export function DesktopApp({ api }: { api: DesktopAPI }) {
  const chat = useDesktopChat(api)
  const windowWidth = useSyncExternalStore(subscribeToWindowWidth, () => window.innerWidth)
  const navigationDefault = windowWidth <= 960 ? 146 : windowWidth <= 1170 ? 169 : 209
  const navigationMax = Math.max(146, Math.min(320, Math.floor(windowWidth * 0.3)))
  const navigation = usePanelWidth('shop.layout.navigationWidth', navigationDefault, 146, navigationMax)
  const assistantDefault = Math.min(320, Math.max(270, Math.round(windowWidth * 0.23)))
  const assistantMax = Math.max(270, Math.min(600, windowWidth - navigation.width - 2 * panelDividerWidth - 400))
  const assistant = usePanelWidth('shop.layout.assistantWidth', assistantDefault, 270, assistantMax)
  const [page, setPage] = useState<Page>('chat')
  const [library, setLibrary] = useState<WorkbookSummary[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [activeFileId, setActiveFileId] = useState<string | null>(null)
  const [locateRange, setLocateRange] = useState<RangeRef | null>(null)
  const [openChartId, setOpenChartId] = useState<string | null>(null)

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
    return context.range ? `${name}!${context.range}` : name
  }

  function openChart(chart: ChartPayload) {
    setOpenChartId(chart.chartId)
    setPage('charts')
  }

  function showSource(ref: RangeRef) {
    setActiveFileId(ref.fileId)
    setLocateRange({ ...ref })
    setPage('data')
  }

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
    disabled: chat.restoring || !!chat.historyError || chat.sending,
    historyError: chat.historyError,
  }

  return <div className="desktop-shell" style={{
    '--navigation-width': `${navigation.width}px`,
    '--assistant-width': `${assistant.width}px`,
    '--panel-divider-width': `${panelDividerWidth}px`,
  } as CSSProperties}>
    <aside className="desktop-sidebar" id="desktop-navigation">
      <Brand />
      <nav className="desktop-nav" aria-label="工作区">
        {pages.map(({ id, label, Icon }) =>
          <button type="button" key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
            <Icon size={17} aria-hidden="true" /><span>{label}</span>
          </button>
        )}
      </nav>
      <div className="desktop-library" aria-label="已导入文件">
        <h2>已导入文件</h2>
        {libraryLoading && <p role="status">正在读取文件…</p>}
        {libraryError && <div className="desktop-library-error">
          <p role="alert">{libraryError}</p>
          <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>重试</button>
        </div>}
        {!libraryLoading && !libraryError && library.length === 0 && <p>暂无工作簿</p>}
        {library.map((file) =>
          <button type="button" key={file.fileId} aria-pressed={activeFileId === file.fileId}
            title={file.fileName} onClick={() => openWorkbook(file.fileId)}>
            <FileSpreadsheet size={15} aria-hidden="true" /><span>{file.fileName}</span>
          </button>
        )}
      </div>
      <p className="desktop-sidebar-note"><HardDrive size={15} aria-hidden="true" />文件存于本机</p>
    </aside>
    <PanelDivider panel={navigation} side="left" label="调整导航栏宽度" controls="desktop-navigation" />
    <div className="desktop-pane">
      {page === 'chat' && <div className="desktop-chat-layout">
        <header className="workspace-header">
          <h1 className="workspace-title"><MessageCircle size={16} aria-hidden="true" />诊断对话</h1>
          <div className="header-actions">
            {(chat.messages.length > 0 || chat.historyError) &&
              <Button className="new-chat" type="button" size="sm" variant="ghost" onClick={chat.reset}
                disabled={chat.sending || chat.restoring} aria-label="新对话" title="新对话">
                <SquarePen size={16} aria-hidden="true" /><span>新对话</span>
              </Button>}
          </div>
        </header>
        <DiagnosisChat {...chatProps} messages={chat.messages} onSend={(message) => chat.send(message)}
          welcome={<div className="welcome-copy">
            <div className="welcome-icon"><MessageCircleDashed size={23} aria-hidden="true" /></div>
            <h2>想了解什么经营问题？</h2>
            <p>可以先描述你观察到的变化。</p>
          </div>}
        />
        <aside className="evidence-sidebar" aria-label="经营数据">
          <section className="sales-panel" aria-label="销量概览">
            <h2>销量概览</h2>
            {selectedChart
              ? <button className="chat-chart-link" type="button" onClick={() => openChart(selectedChart.chart)}>
                  <ChartNoAxesCombined size={16} aria-hidden="true" /><span>{selectedChart.chart.spec.title}</span>
                </button>
              : <div className="empty-chart">暂无销量数据</div>}
          </section>
        </aside>
      </div>}
      {page === 'data' && <DataWorkspace data={api.data} workbook={workbook} libraryLoading={libraryLoading}
        locateRange={locateRange} onImported={afterImport}
        assistantDivider={<PanelDivider panel={assistant} side="right" label="调整助手栏宽度" controls="data-assistant" />}
        renderAssistant={(selection, close) => <section className="desktop-data-assistant" aria-label="店知助手">
          <div className="desktop-assistant-heading">
            <h2><MessageCircle size={17} aria-hidden="true" />店知助手</h2>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭助手" onClick={close}><X size={16} /></Button>
          </div>
          <div className="desktop-assistant-context">
            <p>已引用选区</p>
            <span className="chat-context-label"><Grid2X2 size={13} aria-hidden="true" />{describeContext(selection)}</span>
          </div>
          <DiagnosisChat {...chatProps}
            messages={chat.messages.filter((message) => message.context?.fileId === selection.fileId)}
            onSend={(message) => chat.send(message, selection)}
            welcome={<div className="welcome-copy"><h2>想了解这段数据的什么？</h2><p>可以比较周期变化，或按表里已有的列拆分。</p></div>}
          />
        </section>}
      />}
      {page === 'charts' && <ChartWorkspace payload={selectedChart?.chart ?? null} sourceQuestion={selectedChart?.question}
        resolveSource={findSource} onLocateSource={showSource} onGoToData={() => setPage('data')} />}
    </div>
  </div>
}
