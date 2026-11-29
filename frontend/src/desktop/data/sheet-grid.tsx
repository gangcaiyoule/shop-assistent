import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Copy, MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { SheetColumnMenu } from './sheet-column-menu'
import { SheetCellEditor, type CellEditorState } from './sheet-cell-editor'
import type { CellValue, SheetFilter, SheetPage } from '../../../../desktop/data-contract'
import { boundsOf, excelColumnNumber, formatCell, type CellAddress, type CellSelection } from './data-model'

type GridProps = {
  page: SheetPage
  selection?: CellSelection | null
  reveal?: CellAddress | null
  onSelect?: (selection: CellSelection | null) => void
  onEdit?: (row: number, columnId: string) => void
  filters?: SheetFilter[]
  onFilter?: (columnId: string, values: CellValue[] | null) => void
  editor?: CellEditorState | null
  saving?: boolean
  busy?: boolean
  editError?: string | null
  onEditorText?: (text: string) => void
  onSaveCell?: () => void
  onCancelEdit?: () => void
  onPageBoundary?: (direction: -1 | 1, selection: CellSelection, dragging: boolean, extend: boolean) => boolean
  onAsk?: () => void
  onCopy?: () => void
}

type Drag = {
  pointerId: number
  anchor: CellAddress
  focus: CellAddress
  x: number
  y: number
  waiting?: -1 | 1
}

function addressOf(target: EventTarget | null, frame: HTMLElement): CellAddress | null {
  const cell = target instanceof Element ? target.closest<HTMLElement>('[data-grid-row][data-grid-column]') : null
  return cell && frame.contains(cell)
    ? { row: Number(cell.dataset.gridRow), column: Number(cell.dataset.gridColumn) }
    : null
}

function sameCell(first: CellAddress, second: CellAddress) {
  return first.row === second.row && first.column === second.column
}

export function SheetGrid({ page, selection, reveal, onSelect, onEdit, filters = [], onFilter, editor, saving = false, busy = false, editError, onEditorText, onSaveCell, onCancelEdit, onPageBoundary, onAsk, onCopy }: GridProps) {
  const { sheet, columns, rows } = page
  const [widths, setWidths] = useState<Record<string, number>>({})
  const autoWidth = (id: string, label: string) => Math.min(360, Math.max(120, ...[label, ...rows.map((row) => formatCell(row.values[id]))].map((text) => [...text].reduce((size, character) => size + (character.charCodeAt(0) > 255 ? 14 : 8), 55))))
  const sizes = columns.map((column) => widths[column.id] ?? autoWidth(column.id, column.label))
  const frame = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLTableSectionElement>(null)
  const drag = useRef<Drag | null>(null)
  const animation = useRef(0)
  const [actions, setActions] = useState<{ x: number; y: number } | null>(null)
  const latest = useRef({ busy, onSelect, onPageBoundary })
  latest.current = { busy, onSelect, onPageBoundary }
  const selectable = Boolean(onSelect)
  const actionsEnabled = Boolean(onAsk)
  const rectangle = selection ? boundsOf(selection) : null
  const columnNumbers = columns.map((column) => excelColumnNumber(column.id))
  const focusCell = selection?.focus
  const focusVisible = Boolean(focusCell
    && rows.some((row) => row.excelRow === focusCell.row)
    && columnNumbers.includes(focusCell.column))

  function findCell({ row, column }: CellAddress) {
    return frame.current?.querySelector<HTMLElement>(
      '[data-grid-row="' + row + '"][data-grid-column="' + column + '"]',
    )
  }

  useLayoutEffect(() => {
    const current = drag.current
    if (current?.waiting && !busy && rows.length && frame.current) {
      const direction = current.waiting
      current.waiting = undefined
      frame.current.scrollTop = direction > 0 ? 0 : frame.current.scrollHeight
      current.focus = { row: (direction > 0 ? rows[0] : rows.at(-1)!).excelRow, column: current.focus.column }
      onSelect?.({ anchor: current.anchor, focus: current.focus })
      animation.current = requestAnimationFrame(updateDrag)
    }
    if (reveal) {
      findCell(reveal)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (!editor) findCell(reveal)?.focus({ preventScroll: true })
    }
  }, [page, reveal, editor, busy])

  useEffect(() => { setActions(null) }, [page, editor])
  useEffect(() => { if (!actionsEnabled) setActions(null) }, [actionsEnabled])

  useEffect(() => () => cancelAnimationFrame(animation.current), [])

  function updateDrag() {
    animation.current = 0
    const current = drag.current
    const viewport = frame.current
    if (!current || !viewport || current.waiting || latest.current.busy) return
    const box = viewport.getBoundingClientRect()
    const visibleTop = box.top + (heading.current?.getBoundingClientRect().height ?? 0) + 1
    const visibleLeft = box.left + 44
    const visibleBottom = box.top + viewport.clientHeight - 1
    const visibleRight = box.left + viewport.clientWidth - 1
    if (visibleTop >= visibleBottom || visibleLeft >= visibleRight) return
    const edge = 22
    const x = Math.max(visibleLeft, Math.min(visibleRight, current.x))
    const y = Math.max(visibleTop, Math.min(visibleBottom, current.y))
    const dx = current.x < visibleLeft + edge ? -10 : current.x > visibleRight - edge ? 10 : 0
    const dy = current.y < visibleTop + edge ? -8 : current.y > visibleBottom - edge ? 8 : 0
    const left = viewport.scrollLeft
    const top = viewport.scrollTop
    if (dx) viewport.scrollLeft += dx
    if (dy) viewport.scrollTop += dy

    const cell = addressOf(document.elementFromPoint(x, y), viewport)
    if (cell && !sameCell(cell, current.focus)) {
      current.focus = cell
      latest.current.onSelect?.({ anchor: current.anchor, focus: cell })
    }
    if (viewport.scrollLeft !== left || viewport.scrollTop !== top) {
      animation.current = requestAnimationFrame(updateDrag)
    } else if (dy && latest.current.onPageBoundary) {
      const direction = dy > 0 ? 1 : -1
      if (latest.current.onPageBoundary(direction, { anchor: current.anchor, focus: current.focus }, true, true)) current.waiting = direction
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (editor || busy) return
    if (!onSelect || event.button !== 0 || !event.isPrimary) return
    const cell = addressOf(event.target, event.currentTarget)
    if (!cell) return
    const anchor = event.shiftKey && selection ? selection.anchor : cell
    setActions(null)
    drag.current = { pointerId: event.pointerId, anchor, focus: cell, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
    findCell(cell)?.focus({ preventScroll: true })
    onSelect({ anchor, focus: cell })
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    current.x = event.clientX
    current.y = event.clientY
    if (!animation.current) animation.current = requestAnimationFrame(updateDrag)
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    cancelAnimationFrame(animation.current)
    animation.current = 0
    if (event.type === 'pointerup') {
      const cell = addressOf(document.elementFromPoint(event.clientX, event.clientY), event.currentTarget)
      if (cell) {
        current.focus = cell
        onSelect?.({ anchor: current.anchor, focus: cell })
      }
    }
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    findCell(current.focus)?.focus({ preventScroll: true })
    if (event.type === 'pointerup' && !busy && onAsk) setActions({ x: event.clientX, y: event.clientY })
  }

  function handleGridKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!onSelect || editor || busy) return
    const cell = addressOf(event.target, event.currentTarget)
    if (!cell) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && onCopy) {
      event.preventDefault()
      onCopy()
      return
    }
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      event.preventDefault()
      const box = findCell(cell)?.getBoundingClientRect()
      if (box && onAsk) setActions({ x: box.left, y: box.top })
      return
    }
    if ((event.key === 'Enter' || event.key === 'F2') && onEdit) {
      event.preventDefault()
      onEdit(cell.row, columns.find((column) => excelColumnNumber(column.id) === cell.column)!.id)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onSelect(null)
      findCell({ row: rows[0].excelRow, column: columnNumbers[0] })?.focus({ preventScroll: true })
      return
    }

    let rowIndex = rows.findIndex((row) => row.excelRow === cell.row)
    let columnIndex = columnNumbers.indexOf(cell.column)
    switch (event.key) {
      case 'ArrowUp': rowIndex = Math.max(0, rowIndex - 1); break
      case 'ArrowDown': rowIndex = Math.min(rows.length - 1, rowIndex + 1); break
      case 'ArrowLeft': columnIndex = Math.max(0, columnIndex - 1); break
      case 'ArrowRight': columnIndex = Math.min(columns.length - 1, columnIndex + 1); break
      case 'Home': columnIndex = 0; break
      case 'End': columnIndex = columns.length - 1; break
      case ' ': break
      default: return
    }
    event.preventDefault()
    const next = { row: rows[rowIndex].excelRow, column: columnNumbers[columnIndex] }
    const direction = event.key === 'ArrowUp' && rowIndex === 0 && cell.row === rows[0].excelRow ? -1
      : event.key === 'ArrowDown' && rowIndex === rows.length - 1 && cell.row === rows.at(-1)?.excelRow ? 1 : null
    setActions(null)
    if (direction && onPageBoundary?.(direction, { anchor: event.shiftKey && selection ? selection.anchor : next, focus: next }, false, event.shiftKey)) return
    onSelect({ anchor: event.shiftKey && selection ? selection.anchor : next, focus: next })
    findCell(next)?.focus()
  }

  return <><div
    ref={frame}
    className="data-grid-scroll"
    onDoubleClick={(event) => {
      const cell = addressOf(document.elementFromPoint(event.clientX, event.clientY), event.currentTarget)
      if (cell && !editor && !busy) onEdit?.(cell.row, columns.find((column) => excelColumnNumber(column.id) === cell.column)!.id)
    }}
    onPointerDown={handlePointerDown}
    onPointerMove={handlePointerMove}
    onPointerUp={endDrag}
    onPointerCancel={endDrag}
    onLostPointerCapture={endDrag}
    onKeyDown={handleGridKey}
  >
    <table
      className="data-grid"
      data-selectable={selectable || undefined}
      role={selectable ? 'grid' : undefined}
      aria-label={sheet.name}
      aria-multiselectable={selectable || undefined}
      style={{ width: 44 + sizes.reduce((sum, size) => sum + size, 0), minWidth: '100%' }}
    >
      <colgroup>
        <col className="data-grid-index-col" />
        {columns.map((column, index) => <col key={column.id} style={{ width: sizes[index] }} />)}
      </colgroup>
      <thead ref={heading}>
        <tr className="data-grid-letters" aria-hidden="true">
          <th className="data-grid-index" />
          {columns.map((column) => <th key={column.id} data-selected={focusCell?.column === excelColumnNumber(column.id) || undefined}>{column.id}</th>)}
        </tr>
        <tr className="data-grid-fields">
          <th scope="row" className="data-grid-index">{sheet.headerRow}</th>
          {columns.map((column) => <SheetColumnMenu key={column.id} column={column} values={page.choices?.[column.id] ?? []}
            filters={filters} disabled={Boolean(editor) || saving} onFilter={onFilter}>
            <span className="sheet-column-resize" role="separator" tabIndex={0} aria-valuemin={90} aria-valuemax={600} aria-valuenow={sizes[columns.indexOf(column)]} aria-orientation="vertical"
              onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.stopPropagation(); event.preventDefault(); setWidths((current) => ({ ...current, [column.id]: Math.max(90, Math.min(600, sizes[columns.indexOf(column)] + (event.key === 'ArrowRight' ? 16 : -16))) })) } }} aria-label={`调整${column.label}列宽`}
              onDoubleClick={() => setWidths((current) => ({ ...current, [column.id]: autoWidth(column.id, column.label) }))}
              onPointerDown={(event) => {
                event.stopPropagation()
                event.preventDefault()
                const start = event.clientX
                const width = sizes[columns.indexOf(column)]
                const target = event.currentTarget
                target.setPointerCapture(event.pointerId)
                target.onpointermove = (move) => setWidths((current) => ({ ...current, [column.id]: Math.max(90, Math.min(600, width + move.clientX - start)) }))
                target.onpointerup = () => { target.onpointermove = null; target.onpointerup = null }
                target.onpointercancel = () => { target.onpointermove = null; target.onpointerup = null }
              }} />
          </SheetColumnMenu>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => {
          const selectedRow = Boolean(rectangle && row.excelRow >= rectangle.top && row.excelRow <= rectangle.bottom)
          return <tr key={row.excelRow}>
            <th scope="row" className="data-grid-index" data-selected={selectedRow || undefined}>{row.excelRow}</th>
            {columns.map((column, columnIndex) => {
              const columnNumber = columnNumbers[columnIndex]
              const withinRange = Boolean(rectangle && selectedRow && columnNumber >= rectangle.left && columnNumber <= rectangle.right)
              const isEditing = editor?.row === row.excelRow && editor.columnId === column.id
              const value = row.values[column.id]
              const label = formatCell(value)
              const keyboardFocus = focusVisible && focusCell
                ? sameCell(focusCell, { row: row.excelRow, column: columnNumber })
                : rowIndex === 0 && columnIndex === 0
              return <td
                key={column.id}
                role={selectable ? 'gridcell' : undefined}
                tabIndex={selectable ? (keyboardFocus ? 0 : -1) : undefined}
                aria-selected={selectable ? withinRange : undefined}
                aria-label={label ? undefined : '空白'}
                title={label || undefined}
                data-editing={isEditing || undefined}
                data-grid-row={row.excelRow}
                data-grid-column={columnNumber}
                data-number={typeof value === 'number' || undefined}
                data-selected={withinRange || undefined}
                data-top={withinRange && row.excelRow === rectangle?.top || undefined}
                data-bottom={withinRange && row.excelRow === rectangle?.bottom || undefined}
                data-start={withinRange && columnNumber === rectangle?.left || undefined}
                data-end={withinRange && columnNumber === rectangle?.right || undefined}
              >{isEditing && editor ? <SheetCellEditor editor={editor} saving={saving} error={editError}
                onText={onEditorText!} onSave={onSaveCell!} onCancel={onCancelEdit!} /> : label}</td>
            })}
          </tr>
        })}
        {rows.length === 0 && <tr><td className="data-grid-no-rows" colSpan={columns.length + 1}>{filters.length ? '没有符合筛选条件的数据。' : '这张表还没有数据行。'}</td></tr>}
      </tbody>
    </table>
  </div>
    <Popover open={Boolean(actions && selection && !editor && !busy && onAsk)} onOpenChange={(open) => { if (!open) setActions(null) }}>
      <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => new DOMRect(actions?.x ?? 0, actions?.y ?? 0, 0, 0) } }} />
      <PopoverContent className="sheet-selection-actions" side="top" align="start" sideOffset={9}
        onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => { if (frame.current?.contains(event.target as Node)) event.preventDefault() }}>
        <Button type="button" variant="ghost" size="sm" onClick={() => { onAsk?.(); setActions(null) }}><MessageCircle data-icon="inline-start" />询问助手</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { onCopy?.(); setActions(null) }}><Copy data-icon="inline-start" />复制</Button>
      </PopoverContent>
    </Popover>
  </>
}
