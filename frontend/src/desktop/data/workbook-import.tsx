import { useCallback, useState } from 'react'
import { AlertCircle, FileSpreadsheet, FolderOpen, HardDrive, LoaderCircle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { DesktopData, ImportPreview, SheetImportOptions } from '../../../../desktop/data-contract'
import { useDataRequest } from './data-model'
import { SheetGrid } from './sheet-grid'

type ImportProps = {
  data: DesktopData
  preview: ImportPreview
  busy: 'pick' | 'save' | null
  error: string | null
  onPick: () => void
  onCancel: () => void
  onCommit: (sheets: SheetImportOptions[]) => void
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bytes / 1024) + ' KB'
}

function validHeader(raw: string, lastRow: number) {
  const row = Number(raw)
  return /^[1-9]\d*$/.test(raw) && row <= lastRow ? row : null
}

export function WorkbookImport({ data, preview, busy, error, onPick, onCancel, onCommit }: ImportProps) {
  const [activeSheetId, setActiveSheetId] = useState(preview.sheets[0]?.sheetId)
  const [included, setIncluded] = useState(() => new Set(preview.sheets.filter((sheet) => sheet.columnCount > 0).map((sheet) => sheet.sheetId)))
  const [headers, setHeaders] = useState<Record<string, string>>({})
  const sheet = preview.sheets.find((entry) => entry.sheetId === activeSheetId)
  const headerInput = sheet ? headers[sheet.sheetId] ?? String(sheet.headerRow) : ''
  const headerMax = sheet ? sheet.headerRow + sheet.rowCount : 0
  const effectiveHeader = validHeader(headerInput, headerMax)

  const load = useCallback(() => data.previewSheet({
    previewId: preview.previewId,
    sheetId: activeSheetId!,
    headerRow: effectiveHeader!,
  }), [data, preview.previewId, activeSheetId, effectiveHeader])
  const current = useDataRequest(sheet && sheet.columnCount > 0 && effectiveHeader !== null ? load : null)

  const selected = preview.sheets.filter((entry) => included.has(entry.sheetId))
  const settings = selected.map((entry) => ({
    sheetId: entry.sheetId,
    headerRow: validHeader(headers[entry.sheetId] ?? String(entry.headerRow), entry.headerRow + entry.rowCount),
  }))
  const selectedHeaderInvalid = settings.some((entry) => entry.headerRow === null)
  const currentSelected = sheet ? included.has(sheet.sheetId) : false
  const canCommit = !busy && settings.length > 0 && !selectedHeaderInvalid && (!currentSelected || Boolean(current.value))

  function toggleSheet(sheetId: string, checked: boolean) {
    setIncluded((entries) => {
      const next = new Set(entries)
      if (checked) next.add(sheetId)
      else next.delete(sheetId)
      return next
    })
  }

  function commit() {
    if (!canCommit) return
    onCommit(settings.map((entry) => ({ sheetId: entry.sheetId, headerRow: entry.headerRow! })))
  }

  return <div className="data-import">
    <div className="data-import-content">
      <div className="data-import-intro">
        <h2>导入预览</h2>
        <p>勾选要导入的工作表，确认列名和数据。</p>
      </div>

      <div className="data-import-file">
        <span className="data-file-mark"><FileSpreadsheet size={20} aria-hidden="true" /></span>
        <div className="data-import-file-name">
          <strong title={preview.fileName}>{preview.fileName}</strong>
          <span>{preview.sheets.length} 张工作表 · {formatBytes(preview.sizeBytes)}</span>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={onPick}>
          {busy === 'pick' ? <LoaderCircle className="data-spin" aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
          更换文件
        </Button>
      </div>

      {error && <p className="data-inline-error" role="alert"><AlertCircle aria-hidden="true" />{error}</p>}

      <div className="data-import-layout">
        <section className="data-import-options" aria-labelledby="data-import-sheets">
          <div className="data-section-line">
            <h3 id="data-import-sheets">工作表</h3>
            <span>已选 {included.size} 张</span>
          </div>
          <div className="data-import-sheet-list">
            {preview.sheets.map((entry) => {
              const active = entry.sheetId === activeSheetId
              const lastRow = entry.headerRow + entry.rowCount
              const displayedHeader = validHeader(headers[entry.sheetId] ?? String(entry.headerRow), lastRow)
              const count = active && current.value ? current.value.sheet.rowCount : lastRow - (displayedHeader ?? entry.headerRow)
              return <div className="data-import-sheet-choice" key={entry.sheetId} data-active={active || undefined}>
                <label className="data-import-check">
                  <input
                    type="checkbox"
                    checked={included.has(entry.sheetId)}
                    disabled={Boolean(busy) || entry.columnCount === 0}
                    aria-label={'导入 ' + entry.name}
                    onChange={(event) => toggleSheet(entry.sheetId, event.currentTarget.checked)}
                  />
                  <span title={entry.name}>
                    <strong>{entry.name}</strong>
                    <span className="data-subtext">{count} 行 · {entry.columnCount} 列</span>
                  </span>
                </label>
                {active
                  ? <span className="data-import-preview-status">正在预览</span>
                  : <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="data-import-preview-link"
                    aria-label={'预览 ' + entry.name}
                    disabled={Boolean(busy)}
                    onClick={() => setActiveSheetId(entry.sheetId)}
                  >预览</Button>}
              </div>
            })}
            {preview.sheets.length === 0 && <p className="data-inline-empty">没有可导入的工作表。</p>}
          </div>

          {sheet && sheet.columnCount > 0 && <div className="data-import-header-config">
            <label htmlFor="import-excel-header-row" className="data-import-header-label">{sheet.name}的表头</label>
            <div className="data-import-row-field">
              <span aria-hidden="true">第</span>
              <input
                id="import-excel-header-row"
                type="number"
                inputMode="numeric"
                aria-label="表头行"
                aria-describedby="import-excel-header-description"
                aria-invalid={effectiveHeader === null || undefined}
                min={1}
                max={headerMax}
                value={headerInput}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  setHeaders((previous) => ({ ...previous, [sheet.sheetId]: value }))
                }}
              />
              <span aria-hidden="true">行</span>
            </div>
            <p className="data-subtext" id="import-excel-header-description">
              {effectiveHeader === null
                ? '请输入 1 至 ' + headerMax + ' 之间的整数。'
                : '如果前几行是标题或说明，可以指定包含列名的那一行。'}
            </p>
          </div>}
        </section>

        <section className="data-import-preview" aria-label="工作表预览">
          <div className="data-section-line">
            <h3>{sheet ? sheet.name + '预览' : '工作表预览'}</h3>
            {current.value && <span>{current.value.sheet.rowCount} 行 · {current.value.sheet.columnCount} 列</span>}
          </div>
          <div className="data-table-frame data-import-table-frame">
            {current.loading && <p className="data-inline-state" role="status"><LoaderCircle className="data-spin" aria-hidden="true" />正在读取预览…</p>}
            {current.error && <div className="data-inline-state" role="alert">
              <AlertCircle aria-hidden="true" /><span>{current.error}</span>
              <Button type="button" variant="outline" size="sm" onClick={current.retry}>重试</Button>
            </div>}
            {current.value && <>
              <SheetGrid page={current.value} />
              <div className="data-table-footer">
                <span>{current.value.rows.length > 0 ? '预览前 ' + current.value.rows.length + ' 行' : '暂无数据行'}</span>
                <span>表头在第 {current.value.sheet.headerRow} 行</span>
              </div>
            </>}
            {!current.loading && !current.error && !current.value &&
              <p className="data-inline-state">{sheet && sheet.columnCount > 0 ? '请先指定有效的表头行。' : '没有可预览的数据。'}</p>}
          </div>
        </section>
      </div>
    </div>
    <footer className="data-import-footer">
      <span><HardDrive size={14} aria-hidden="true" />确认后将文件副本保存到此电脑</span>
      <div className="data-import-actions">
        <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={onCancel}>取消</Button>
        <Button type="button" className="data-primary" disabled={!canCommit} onClick={commit}>
          {busy === 'save' && <LoaderCircle className="data-spin" aria-hidden="true" />}
          {busy === 'save' ? '正在导入…' : included.size > 0 ? '导入 ' + included.size + ' 张工作表' : '导入工作表'}
        </Button>
      </div>
    </footer>
  </div>
}
