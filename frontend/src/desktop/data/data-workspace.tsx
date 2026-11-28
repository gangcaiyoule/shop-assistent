import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ChevronLeft, ChevronRight, Download, FileSpreadsheet, LoaderCircle, MessageCircle, Scan, Table2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import type { DesktopData, ImportPreview, RangeRef, SheetImportOptions, WorkbookSummary } from '../../../../desktop/data-contract'
import { dividerTargetSize, usePanelWidth } from '../use-panel-width'
import { boundsOf, dataMessage, excelRangeOf, selectionFromRange, useDataRequest, type CellAddress, type CellSelection } from './data-model'
import { SheetGrid } from './sheet-grid'
import { WorkbookImport } from './workbook-import'
import './data-workspace.css'

export type DataWorkspaceProps = {
  data: DesktopData
  workbook: WorkbookSummary | null
  libraryLoading?: boolean
  locateRange: RangeRef | null
  onImported: (workbook: WorkbookSummary) => void
  windowWidth: number
  renderAssistant: (selection: RangeRef, close: () => void) => ReactNode
}

const pageSize = 40
const assistantPanelId = 'data-assistant-panel'
const countFormat = new Intl.NumberFormat('zh-CN')
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' })

function importedDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date) + '导入'
}

function WorkspaceLoading({ children }: { children: ReactNode }) {
  return <p className="data-inline-state" role="status"><LoaderCircle className="data-spin" aria-hidden="true" />{children}</p>
}

function WorkbookScreen({ data, workbook, locateRange, windowWidth, renderAssistant }: {
  data: DesktopData
  workbook: WorkbookSummary
  locateRange: RangeRef | null
  windowWidth: number
  renderAssistant: DataWorkspaceProps['renderAssistant']
}) {
  const [view, setView] = useState<{
    sheetId: string | undefined
    offset: number
    selection: CellSelection | null
    reveal: CellAddress | null
  }>({ sheetId: workbook.sheets[0]?.sheetId, offset: 0, selection: null, reveal: null })
  const [assistant, setAssistant] = useState<RangeRef | null>(null)
  const assistantOverlay = windowWidth <= 1000
  const width = usePanelWidth(assistantPanelId, 'shop.layout.assistantWidth', Math.min(320, Math.max(270, Math.round(windowWidth * 0.23))))
  const [locationError, setLocationError] = useState<string | null>(null)
  const handledLocation = useRef<RangeRef | null>(null)
  const sheet = workbook.sheets.find((item) => item.sheetId === view.sheetId) ?? workbook.sheets[0]
  const sheetId = sheet?.sheetId
  const date = importedDate(workbook.importedAt)

  useEffect(() => {
    if (!locateRange || locateRange.fileId !== workbook.fileId || handledLocation.current === locateRange) return
    handledLocation.current = locateRange
    const targetSheet = workbook.sheets.find((item) => item.sheetId === locateRange.sheetId)
    const parsed = selectionFromRange(locateRange.range)
    if (!targetSheet || !parsed) {
      setLocationError('找不到图表引用的数据范围。')
      return
    }

    const bounds = boundsOf(parsed)
    const firstRow = Math.max(bounds.top, targetSheet.headerRow + 1)
    const lastRow = Math.min(bounds.bottom, targetSheet.headerRow + targetSheet.rowCount)
    const lastColumn = Math.min(bounds.right, targetSheet.columnCount)
    if (firstRow > lastRow || bounds.left > lastColumn) {
      setLocationError('图表引用的范围在当前工作表中没有可显示的数据。')
      return
    }

    const start = { row: firstRow, column: bounds.left }
    setView({
      sheetId: targetSheet.sheetId,
      offset: Math.floor((firstRow - targetSheet.headerRow - 1) / pageSize) * pageSize,
      selection: { anchor: start, focus: { row: lastRow, column: lastColumn } },
      reveal: start,
    })
    setLocationError(null)
  }, [locateRange, workbook.fileId, workbook.sheets])

  const load = useCallback(() => data.readSheetPage({
    fileId: workbook.fileId,
    sheetId: sheetId!,
    offset: view.offset,
    limit: pageSize,
  }), [data, workbook.fileId, sheetId, view.offset])
  const page = useDataRequest(sheetId ? load : null)
  const range = view.selection && excelRangeOf(view.selection)
  const rect = view.selection ? boundsOf(view.selection) : null
  const selectedCount = rect ? (rect.bottom - rect.top + 1) * (rect.right - rect.left + 1) : 0

  function selectSheet(id: string) {
    if (id === sheetId) return
    setLocationError(null)
    setView({ sheetId: id, offset: 0, selection: null, reveal: null })
  }

  function turnPage(offset: number) {
    setView((current) => ({ ...current, offset, reveal: null }))
  }

  const workbookContent = (
    <section className="data-workbook" aria-label="工作簿">
      <div className="data-workbook-heading">
        <span className="data-file-mark"><FileSpreadsheet size={22} aria-hidden="true" /></span>
        <div className="data-workbook-name">
          <h2 title={workbook.fileName}>{workbook.fileName}</h2>
          <p>{workbook.sheets.length} 张工作表{date && ' · ' + date}</p>
        </div>
      </div>
      <div className="data-workbook-toolbar">
        <div className="data-sheet-switcher" role="group" aria-label="切换工作表">
          {workbook.sheets.map((entry) => <button
            type="button"
            key={entry.sheetId}
            className="data-sheet-tab"
            aria-pressed={entry.sheetId === sheetId}
            onClick={() => selectSheet(entry.sheetId)}
          >{entry.name}</button>)}
        </div>
        <div className="data-selection-actions">
          {range && <span className="data-selection-address"><Scan size={14} aria-hidden="true" />{range}</span>}
          <Button
            type="button"
            className="data-primary"
            size="sm"
            disabled={!range || !sheetId || page.loading || Boolean(page.error)}
            onClick={() => {
              if (range && sheetId) setAssistant({ fileId: workbook.fileId, sheetId, range })
            }}
          ><MessageCircle aria-hidden="true" />询问助手</Button>
        </div>
      </div>
      {locationError && <p className="data-inline-error" role="alert"><AlertCircle aria-hidden="true" />{locationError}</p>}

      <div className="data-table-frame data-workbook-table-frame">
        {page.loading && <WorkspaceLoading>正在读取工作表…</WorkspaceLoading>}
        {page.error && <div className="data-inline-state" role="alert">
          <AlertCircle aria-hidden="true" /><span>{page.error}</span>
          <Button type="button" variant="outline" size="sm" onClick={page.retry}>重试</Button>
        </div>}
        {page.value && <>
          <SheetGrid
            page={page.value}
            selection={view.selection}
            reveal={view.reveal}
            onSelect={(selection) => setView((current) => ({ ...current, selection, reveal: null }))}
          />
          <div className="data-table-footer">
            <span>{countFormat.format(page.value.sheet.rowCount)} 行 · {countFormat.format(page.value.sheet.columnCount)} 列</span>
            {page.value.sheet.rowCount > pageSize && <div className="data-pagination" role="group" aria-label="工作表分页">
              <Button
                type="button" variant="ghost" size="icon-xs" aria-label="上一页"
                disabled={view.offset === 0} onClick={() => turnPage(Math.max(0, view.offset - pageSize))}
              ><ChevronLeft aria-hidden="true" /></Button>
              <span>第 {Math.floor(view.offset / pageSize) + 1} / {Math.ceil(page.value.sheet.rowCount / pageSize)} 页</span>
              <Button
                type="button" variant="ghost" size="icon-xs" aria-label="下一页"
                disabled={view.offset + pageSize >= page.value.sheet.rowCount} onClick={() => turnPage(view.offset + pageSize)}
              ><ChevronRight aria-hidden="true" /></Button>
            </div>}
            {selectedCount > 0 &&
              <span className="data-selection-count"><Scan size={13} aria-hidden="true" />已选 {countFormat.format(selectedCount)} 个单元格</span>}
          </div>
        </>}
        {!page.loading && !page.error && !page.value && <p className="data-inline-state">暂无可查看的工作表。</p>}
      </div>
    </section>
  )

  return <ResizablePanelGroup className="data-workspace-body" resizeTargetMinimumSize={dividerTargetSize} onLayoutChanged={width.saveWidth}>
    <ResizablePanel minSize={assistant && !assistantOverlay ? '400px' : undefined} style={{ overflow: 'hidden' }}>
      {workbookContent}
    </ResizablePanel>
    {assistant && <>
      <ResizableHandle className="desktop-resize-handle" elementRef={width.handleRef} hidden={assistantOverlay} disabled={assistantOverlay}
        aria-label="调整助手栏宽度" disableDoubleClick />
      <ResizablePanel id={assistantPanelId} defaultSize={width.defaultSize}
        minSize={assistantOverlay ? '0px' : '270px'} maxSize={assistantOverlay ? '0px' : '600px'}
        groupResizeBehavior="preserve-pixel-size" style={{ overflow: 'visible' }}>
        <aside className="data-workspace-assistant" id="data-assistant" aria-label="店知助手" data-overlay={assistantOverlay || undefined}>
          {renderAssistant(assistant, () => setAssistant(null))}
        </aside>
      </ResizablePanel>
    </>}
  </ResizablePanelGroup>
}

export function DataWorkspace({ data, workbook, libraryLoading, locateRange, onImported, windowWidth, renderAssistant }: DataWorkspaceProps) {
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState<'pick' | 'save' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(false)
  const currentPreview = useRef<ImportPreview | null>(null)
  const pending = useRef<'pick' | 'save' | null>(null)

  const discard = useCallback((previewId: string) => {
    void data.discardPreview({ previewId }).catch(() => undefined)
  }, [data])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (currentPreview.current && pending.current !== 'save') discard(currentPreview.current.previewId)
      currentPreview.current = null
    }
  }, [discard])

  async function pick() {
    if (pending.current) return
    pending.current = 'pick'
    setBusy('pick')
    setError(null)
    try {
      const reply = await data.pickWorkbook()
      if (!reply.ok) {
        if (mounted.current) setError(reply.error.message)
        return
      }
      if (!reply.data) return
      if (!mounted.current) {
        discard(reply.data.previewId)
        return
      }
      const previous = currentPreview.current
      currentPreview.current = reply.data
      setPreview(reply.data)
      if (previous) discard(previous.previewId)
    } catch (failure) {
      if (mounted.current) setError(dataMessage(failure, '无法打开 Excel 文件。'))
    } finally {
      pending.current = null
      if (mounted.current) setBusy(null)
    }
  }

  function cancel() {
    if (pending.current) return
    if (currentPreview.current) discard(currentPreview.current.previewId)
    currentPreview.current = null
    setPreview(null)
    setError(null)
  }

  async function commit(sheets: SheetImportOptions[]) {
    const target = currentPreview.current
    if (pending.current || !target) return
    pending.current = 'save'
    setBusy('save')
    setError(null)
    try {
      const reply = await data.commitImport({ previewId: target.previewId, sheets })
      if (!reply.ok) {
        if (mounted.current) setError(reply.error.message)
        else discard(target.previewId)
        return
      }
      currentPreview.current = null
      if (mounted.current) setPreview(null)
      onImported(reply.data)
    } catch (failure) {
      if (mounted.current) setError(dataMessage(failure, '无法保存导入的工作簿。'))
      else discard(target.previewId)
    } finally {
      pending.current = null
      if (mounted.current) setBusy(null)
    }
  }

  return <main className="data-workspace" aria-label="经营数据">
    <header className="data-workspace-header">
      {preview
        ? <div className="data-import-crumb">
            <Button type="button" variant="ghost" size="sm" disabled={Boolean(busy)} onClick={cancel}>经营数据</Button>
            <ChevronRight size={14} aria-hidden="true" />
            <h1>导入 Excel</h1>
          </div>
        : <>
          <h1><Table2 size={17} aria-hidden="true" />经营数据</h1>
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={pick}>
            {busy === 'pick' ? <LoaderCircle className="data-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
            导入 Excel
          </Button>
        </>}
    </header>
    {preview && <WorkbookImport key={preview.previewId} data={data} preview={preview} busy={busy} error={error} onPick={pick} onCancel={cancel} onCommit={commit} />}
    <div className="data-workspace-main" hidden={Boolean(preview)}>
        {error && !preview && <p className="data-inline-error data-workspace-error" role="alert"><AlertCircle aria-hidden="true" />{error}</p>}
        {workbook
          ? <WorkbookScreen key={workbook.fileId} data={data} workbook={workbook} locateRange={locateRange}
            windowWidth={windowWidth} renderAssistant={renderAssistant} />
          : libraryLoading
            ? <WorkspaceLoading>正在读取已导入文件…</WorkspaceLoading>
            : <section className="data-workspace-empty">
              <span className="data-file-mark"><FileSpreadsheet size={22} aria-hidden="true" /></span>
              <h2>还没有导入数据</h2>
              <p>选择本机的 Excel 工作簿，预览并导入需要的工作表。</p>
              <Button type="button" className="data-primary" disabled={Boolean(busy)} onClick={pick}>
                {busy === 'pick' ? <LoaderCircle className="data-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
                选择 Excel 文件
              </Button>
            </section>}
    </div>
  </main>
}
