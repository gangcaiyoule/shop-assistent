import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import type { SheetPage } from '../../../../desktop/data-contract'
import { boundsOf, excelColumnNumber, formatCell, type CellAddress, type CellSelection } from './data-model'

type GridProps = {
  page: SheetPage
  selection?: CellSelection | null
  reveal?: CellAddress | null
  onSelect?: (selection: CellSelection | null) => void
}

type Drag = {
  pointerId: number
  anchor: CellAddress
  focus: CellAddress
  x: number
  y: number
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

export function SheetGrid({ page, selection, reveal, onSelect }: GridProps) {
  const { sheet, columns, rows } = page
  const frame = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLTableSectionElement>(null)
  const drag = useRef<Drag | null>(null)
  const animation = useRef(0)
  const selectable = Boolean(onSelect)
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
    if (reveal) findCell(reveal)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [page, reveal])

  useEffect(() => () => cancelAnimationFrame(animation.current), [])

  function updateDrag() {
    animation.current = 0
    const current = drag.current
    const viewport = frame.current
    if (!current || !viewport) return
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
      onSelect?.({ anchor: current.anchor, focus: cell })
    }
    if (viewport.scrollLeft !== left || viewport.scrollTop !== top) {
      animation.current = requestAnimationFrame(updateDrag)
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!onSelect || event.button !== 0 || !event.isPrimary) return
    const cell = addressOf(event.target, event.currentTarget)
    if (!cell) return
    event.preventDefault()
    const anchor = event.shiftKey && selection ? selection.anchor : cell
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
  }

  function handleGridKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!onSelect) return
    const cell = addressOf(event.target, event.currentTarget)
    if (!cell) return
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
    onSelect({ anchor: event.shiftKey && selection ? selection.anchor : next, focus: next })
    findCell(next)?.focus()
  }

  return <div
    ref={frame}
    className="data-grid-scroll"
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
      style={{ minWidth: 44 + columns.length * 108 }}
    >
      <colgroup>
        <col className="data-grid-index-col" />
        {columns.map((column) => <col key={column.id} />)}
      </colgroup>
      <thead ref={heading}>
        <tr className="data-grid-letters" aria-hidden="true">
          <th className="data-grid-index" />
          {columns.map((column) => <th key={column.id}>{column.id}</th>)}
        </tr>
        <tr className="data-grid-fields">
          <th scope="row" className="data-grid-index">{sheet.headerRow}</th>
          {columns.map((column) => <th key={column.id} scope="col" title={column.label} data-number={column.kind === 'number' || undefined}>
            {column.label || column.id}
          </th>)}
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
                data-grid-row={row.excelRow}
                data-grid-column={columnNumber}
                data-number={typeof value === 'number' || undefined}
                data-selected={withinRange || undefined}
                data-top={withinRange && row.excelRow === rectangle?.top || undefined}
                data-bottom={withinRange && row.excelRow === rectangle?.bottom || undefined}
                data-start={withinRange && columnNumber === rectangle?.left || undefined}
                data-end={withinRange && columnNumber === rectangle?.right || undefined}
              >{label}</td>
            })}
          </tr>
        })}
        {rows.length === 0 && <tr><td className="data-grid-no-rows" colSpan={columns.length + 1}>这张表还没有数据行。</td></tr>}
      </tbody>
    </table>
  </div>
}
