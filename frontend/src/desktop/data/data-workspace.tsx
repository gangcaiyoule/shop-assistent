import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ChevronLeft, ChevronRight, Download, FileSpreadsheet, LoaderCircle, MessageCircle, Filter, Table2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { dividerTargetSize, usePanelWidth } from '../use-panel-width'
import type { CellValue, DataContext, SheetFilter, DesktopData, ImportPreview, RangeRef, SheetImportOptions, WorkbookSummary } from '../../../../desktop/data-contract'
import { boundsOf, dataMessage, excelRangeOf, selectionFromRange, useDataRequest, type CellAddress, type CellSelection } from './data-model'
import { formatCell } from './data-model'
import type { CellEditorState } from './sheet-cell-editor'
import { SheetGrid } from './sheet-grid'
import { WorkbookImport } from './workbook-import'
import './data-workspace.css'

export type DataWorkspaceProps = {
  data: DesktopData
  workbook: WorkbookSummary | null
  hasUnsavedChanges?: boolean
  libraryLoading?: boolean
  locateRange: RangeRef | null
  onImported: (workbook: WorkbookSummary) => void
  windowWidth: number
  onSaved: (workbook: WorkbookSummary) => void
  onDirtyChange: (dirty: boolean) => void
  renderAssistant: (selection: DataContext, close: () => void) => ReactNode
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

function WorkbookScreen({ data, workbook, locateRange, windowWidth, renderAssistant, onSaved, onDirtyChange }: {
  data: DesktopData
  workbook: WorkbookSummary
  locateRange: RangeRef | null
  onSaved: DataWorkspaceProps['onSaved']
  onDirtyChange: DataWorkspaceProps['onDirtyChange']
  windowWidth: number
  renderAssistant: DataWorkspaceProps['renderAssistant']
}) {
  const [view, setView] = useState<{
    sheetId: string | undefined
    offset: number
    selection: CellSelection | null
    reveal: CellAddress | null
  }>({ sheetId: workbook.sheets[0]?.sheetId, offset: 0, selection: null, reveal: null })
  const [assistant, setAssistant] = useState<DataContext | null>(null)
  const [filters, setFilters] = useState<SheetFilter[]>([])
  const [editor, setEditor] = useState<CellEditorState | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const assistantOverlay = windowWidth <= 1000
  const width = usePanelWidth(assistantPanelId, 'shop.layout.assistantWidth', Math.min(320, Math.max(270, Math.round(windowWidth * 0.23))))
  const [locationError, setLocationError] = useState<string | null>(null)
  const handledLocation = useRef<RangeRef | null>(null)
  const sheet = workbook.sheets.find((item) => item.sheetId === view.sheetId) ?? workbook.sheets[0]
  const sheetId = sheet?.sheetId
  const date = importedDate(workbook.importedAt)
  const dirty = editor !== null || saving

  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])

  useEffect(() => {
    if (!locateRange || locateRange.fileId !== workbook.fileId || handledLocation.current === locateRange) return
    if (dirty) return
    handledLocation.current = locateRange
    const target = workbook.sheets.find((item) => item.sheetId === locateRange.sheetId)
    const parsed = selectionFromRange(locateRange.range)
    if (!target || !parsed) { setLocationError('找不到图表引用的数据范围。'); return }
    const bounds = boundsOf(parsed)
    const firstRow = Math.max(bounds.top, target.headerRow + 1)
    const lastRow = Math.min(bounds.bottom, target.headerRow + target.rowCount)
    if (firstRow > lastRow || bounds.left > target.columnCount) { setLocationError('引用范围中没有可显示的数据。'); return }
    const start = { row: firstRow, column: bounds.left }
    setFilters([])
    setView({ sheetId: target.sheetId, offset: Math.floor((firstRow - target.headerRow - 1) / pageSize) * pageSize,
      selection: { anchor: start, focus: { row: lastRow, column: Math.min(bounds.right, target.columnCount) } }, reveal: start })
    setLocationError(null)
  }, [locateRange, workbook.fileId, workbook.sheets, dirty])

  const load = useCallback(() => data.readSheetPage({
    fileId: workbook.fileId, sheetId: sheetId!, offset: view.offset, limit: pageSize, filters, includeSummary: true,
  }), [data, workbook.fileId, sheetId, view.offset, filters])
  const request = useDataRequest(sheetId ? load : null, true)
  const page = request.value?.sheet.sheetId === sheetId ? request.value : undefined
  const matchedRows = page?.matchedRows ?? page?.sheet.rowCount ?? 0
  const range = view.selection && excelRangeOf(view.selection)
  const ready = Boolean(page && !request.loading && !request.error && !dirty)
  useEffect(() => {
    if (!request.loading && page && view.offset > 0 && view.offset >= matchedRows) {
      setView((current) => ({ ...current, offset: Math.max(0, Math.ceil(matchedRows / pageSize) - 1) * pageSize, reveal: null }))
    }
  }, [request.loading, page, matchedRows, view.offset])


  function changeFilter(columnId: string, values: CellValue[] | null) {
    if (dirty) return
    const next = filters.filter((filter) => filter.columnId !== columnId)
    if (values !== null) next.push({ columnId, op: 'in', value: values })
    if (next.length > 12) { setNotice('最多同时筛选 12 列。'); return }
    setFilters(next)
    setView((current) => ({ ...current, offset: 0, selection: null, reveal: null }))
    setNotice('')
  }

  function openEditor(row: number, columnId: string) {
    if (!ready || !page) return
    const original = page.rows.find((item) => item.excelRow === row)?.values[columnId] ?? null
    setEditor({ row, columnId, original, text: original === null ? '' : String(original) })
    setEditError(null)
    setNotice('')
  }

  function focusEditedCell(row: number, columnId: string) {
    setView((current) => ({ ...current, reveal: { row, column: columnId.split('').reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) } }))
  }

  function cancelEdit() {
    if (savingRef.current || !editor) return
    focusEditedCell(editor.row, editor.columnId)
    setEditor(null)
    setEditError(null)
    setNotice('')
  }

  async function saveCell() {
    if (!editor || !page?.revision || !sheetId || savingRef.current) return
    const { row, columnId, original, text } = editor
    const column = page.columns.find((column) => column.id === columnId)!
    let value: CellValue = text === '' ? null : text
    if (text !== '' && (column.kind === 'number' || typeof original === 'number')) {
      value = Number(text.replaceAll(',', '').trim())
      if (!text.trim() || !Number.isFinite(value)) { setEditError('请输入有效数字，或清空单元格。'); return }
    }
    if (text !== '' && column.kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text)) {
      setEditError('请输入有效日期，格式为 YYYY-MM-DD。'); return
    }
    if (text !== '' && (column.kind === 'boolean' || typeof original === 'boolean')) {
      if (!['true', 'false'].includes(text.toLowerCase())) { setEditError('请输入 TRUE 或 FALSE。'); return }
      value = text.toLowerCase() === 'true'
    }
    if (value === original) { cancelEdit(); return }
    savingRef.current = true
    setSaving(true)
    setEditError(null)
    try {
      const result = await data.saveSheet({ fileId: workbook.fileId, sheetId, revision: page.revision, edits: [{ row, columnId, value }] })
      if (!result.ok) { setEditError(result.error.message); return }
      setEditor(null)
      focusEditedCell(row, columnId)
      onSaved(result.data)
      request.retry()
      setNotice(`${columnId}${row} 已保存到本地副本`)
    } catch (error) { setEditError(dataMessage(error, '保存失败，按 Enter 重试。')) }
    finally { savingRef.current = false; setSaving(false) }
  }

  function askAssistant() {
    if (!ready || !sheetId || !matchedRows) return
    setAssistant({ fileId: workbook.fileId, sheetId, ...(range ? { range } : {}),
      filters: filters.map((filter) => filter.op === 'in' ? { ...filter, value: [...filter.value] } : { ...filter }),
      ...(!range ? { rowCount: matchedRows } : {}),
    })
  }

  const workbookContent = (
    <section className="data-workbook" aria-label="工作簿">
      <div className="data-workbook-heading">
        <span className="data-file-mark"><FileSpreadsheet size={22} aria-hidden="true" /></span>
        <div className="data-workbook-name">
          <h2 title={workbook.fileName}>{workbook.fileName}</h2>
          <p>{workbook.sheets.length} 张工作表{date && ' · ' + date} · 本地副本</p>
        </div>
      </div>
      <div className="data-workbook-toolbar">
        <div className="data-sheet-switcher" role="group" aria-label="切换工作表">
          {workbook.sheets.map((entry) => <button type="button" key={entry.sheetId} className="data-sheet-tab"
            aria-pressed={entry.sheetId === sheetId} disabled={dirty} onClick={() => {
              if (entry.sheetId === sheetId) return
              setFilters([]); setNotice(''); setLocationError(null)
              setView({ sheetId: entry.sheetId, offset: 0, selection: null, reveal: null })
            }}>{entry.name}</button>)}
        </div>
        <Button type="button" className="data-primary" size="sm" disabled={!ready || !matchedRows} onClick={askAssistant}>
          <MessageCircle aria-hidden="true" />询问助手
        </Button>
      </div>
      {locationError && <p className="data-inline-error" role="alert"><AlertCircle aria-hidden="true" />{locationError}</p>}
      {!page && request.loading && <WorkspaceLoading>正在读取工作表…</WorkspaceLoading>}
      {request.error && <div className="data-inline-error" role="alert"><AlertCircle size={14} />{request.error}<Button size="sm" variant="ghost" onClick={request.retry}>重试</Button></div>}
      {page && <div className="data-table-frame data-workbook-table-frame" aria-busy={request.loading}>
        <SheetGrid key={sheetId} page={page} selection={view.selection} reveal={view.reveal}
          filters={filters} onFilter={page.choices ? changeFilter : undefined}
          editor={editor} saving={saving} busy={request.loading || Boolean(request.error)} editError={editError}
          onEditorText={(text) => { setEditor((current) => current && { ...current, text }); setEditError(null) }}
          onSaveCell={saveCell} onCancelEdit={cancelEdit} onEdit={openEditor}
          onSelect={(selection) => setView((current) => ({ ...current, selection, reveal: null }))} />
        <div className="data-table-footer sheet-statusbar">
          <span className="sheet-row-count">显示 {countFormat.format(matchedRows)} / {countFormat.format(page.sheet.rowCount)} 行 · {page.sheet.columnCount} 列</span>
          {editor ? <>
            <span id="sheet-edit-status" className="sheet-edit-status" role="status" data-error={Boolean(editError) || undefined}>
              <b className="sheet-cell-address">{editor.columnId}{editor.row}</b>
              <span>{formatCell(editor.original) || '空白'}</span><span aria-hidden="true">→</span>
              <strong>{editor.text || '空白'}{page.columns.find((column) => column.id === editor.columnId)?.label.includes('元') && editor.text ? ' 元' : ''}</strong>
              {saving ? <span>正在保存…</span> : editError && <span>{editError}</span>}
            </span>
            <span className="sheet-edit-shortcuts"><button type="button" disabled={saving} onClick={saveCell}><kbd>Enter</kbd> 保存</button><button type="button" disabled={saving} onClick={cancelEdit}><kbd>Esc</kbd> 取消</button></span>
          </> : <>
            {matchedRows > pageSize && <div className="data-pagination" role="group" aria-label="工作表分页">
              <Button type="button" variant="ghost" size="icon-xs" aria-label="上一页" disabled={request.loading || view.offset === 0} onClick={() => setView((current) => ({ ...current, offset: Math.max(0, current.offset - pageSize), reveal: null }))}><ChevronLeft /></Button>
              <span>第 {Math.floor(view.offset / pageSize) + 1} / {Math.ceil(matchedRows / pageSize)} 页</span>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="下一页" disabled={request.loading || view.offset + pageSize >= matchedRows} onClick={() => setView((current) => ({ ...current, offset: current.offset + pageSize, reveal: null }))}><ChevronRight /></Button>
            </div>}
            <span className="sheet-status-message" role="status">{request.loading ? '正在更新…' : notice}</span>
            {filters.length > 0 && <div className="sheet-active-filters" aria-label="当前筛选条件"><Filter size={13} />{filters.map((filter) => <button type="button" key={filter.columnId} disabled={request.loading} title="点击清除此列筛选" onClick={() => changeFilter(filter.columnId, null)}>
              {page.columns.find((column) => column.id === filter.columnId)?.label} <strong>{filter.op === 'in' ? filter.value.length ? filter.value.map((value) => formatCell(value) || '空白').join('、') : '未选择值' : formatCell(filter.value)}</strong>
            </button>)}</div>}
            {!filters.length && range && <span className="data-selection-address">{range}</span>}
          </>}
        </div>
      </div>}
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

export function DataWorkspace({ data, workbook, libraryLoading, hasUnsavedChanges, locateRange, onImported, onSaved, onDirtyChange, windowWidth, renderAssistant }: DataWorkspaceProps) {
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
          <Button type="button" variant="outline" disabled={Boolean(busy) || hasUnsavedChanges} onClick={pick}>
            {busy === 'pick' ? <LoaderCircle className="data-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
            导入 Excel
          </Button>
        </>}
    </header>
    {preview && <WorkbookImport key={preview.previewId} data={data} preview={preview} busy={busy} error={error} onPick={pick} onCancel={cancel} onCommit={commit} />}
    <div className="data-workspace-main" hidden={Boolean(preview)}>
        {error && !preview && <p className="data-inline-error data-workspace-error" role="alert"><AlertCircle aria-hidden="true" />{error}</p>}
        {workbook
          ? <WorkbookScreen key={workbook.fileId} data={data} workbook={workbook} locateRange={locateRange} windowWidth={windowWidth} renderAssistant={renderAssistant} onSaved={onSaved} onDirtyChange={onDirtyChange} />
          : libraryLoading
            ? <WorkspaceLoading>正在读取已导入文件…</WorkspaceLoading>
            : <section className="data-workspace-empty">
              <span className="data-file-mark"><FileSpreadsheet size={22} aria-hidden="true" /></span>
              <h2>还没有导入数据</h2>
              <p>选择本机的 Excel 工作簿，预览并导入需要的工作表。</p>
              <Button type="button" className="data-primary" disabled={Boolean(busy) || hasUnsavedChanges} onClick={pick}>
                {busy === 'pick' ? <LoaderCircle className="data-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
                选择 Excel 文件
              </Button>
            </section>}
    </div>
  </main>
}
