import { matchesFilters } from './sheet-filters.js'
import type { DataContext, SheetPage, WorkbookStore } from './data-contract.js'

const columnNumber = (id: string) => [...id].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0)
function columnName(value: number) {
  let result = ''
  for (let n = value; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result
  return result
}
function bounds(range: string) {
  const match = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(range.toUpperCase())
  if (!match) throw new Error('引用的单元格范围无效。')
  return { firstColumn: columnNumber(match[1]), lastColumn: columnNumber(match[3] ?? match[1]), firstRow: Number(match[2]), lastRow: Number(match[4] ?? match[2]) }
}

export class DataScopeError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message) }
}

/** A selection is applied before aggregation, including non-contiguous rows and hidden filter columns. */
export function scopedWorkbookStore(store: WorkbookStore, context: DataContext, extraColumns: string[] = []): WorkbookStore {
  const selected = context.rowIds ? new Set(context.rowIds) : undefined
  const selectedBounds = context.range ? bounds(context.range) : undefined
  async function scope(page: SheetPage, requestedColumns?: number[]): Promise<SheetPage> {
    if (context.revision && page.revision && context.revision !== page.revision) throw new Error('引用的数据已发生变化，请重新选择后再询问助手。')
    let filterRows = page.rows
    if (page.rows.length && context.filters?.some((filter) => !page.columns.some((column) => column.id === filter.columnId))) {
      filterRows = (await store.readRange({ fileId: context.fileId, sheetId: context.sheetId,
        range: `A${page.rows[0].excelRow}:${columnName(page.sheet.columnCount)}${page.rows.at(-1)!.excelRow}` })).rows
    }
    const visible = new Set(filterRows.filter((row) => matchesFilters(row, context.filters)).map((row) => row.excelRow))
    const columns = selectedBounds ? page.columns.filter((column) => (columnNumber(column.id) >= selectedBounds.firstColumn && columnNumber(column.id) <= selectedBounds.lastColumn) || extraColumns.includes(column.id)) : page.columns
    const effectiveColumns = requestedColumns ? page.columns.filter((column) => requestedColumns.includes(columnNumber(column.id)) || extraColumns.includes(column.id)) : columns
    if (!effectiveColumns.length) throw new DataScopeError('OUTSIDE_SELECTION', '请求的列与引用范围没有交集。请显式指定需要补读的 range 或 includeColumns，或使用 scope=workbook。', { range: context.range, includeColumns: extraColumns })
    return { ...page, columns: effectiveColumns, rows: page.rows.filter((row) => visible.has(row.excelRow)
      && (!selected || selected.has(row.excelRow))
      && (!selectedBounds || (row.excelRow >= selectedBounds.firstRow && row.excelRow <= selectedBounds.lastRow)))
      .map((row) => ({ ...row, values: Object.fromEntries(effectiveColumns.map(({ id }) => [id, row.values[id] ?? null])) })) }
  }
  return {
    saveSheet: store.saveSheet.bind(store), pickWorkbook: store.pickWorkbook.bind(store), previewSheet: store.previewSheet.bind(store),
    commitImport: store.commitImport.bind(store), discardPreview: store.discardPreview.bind(store), listWorkbooks: store.listWorkbooks.bind(store),
    readSheetPage: async (input) => scope(await store.readSheetPage(input)),
    readRange: async (input) => {
      const requested = bounds(input.range)
      if (selectedBounds && (requested.lastRow < selectedBounds.firstRow || requested.firstRow > selectedBounds.lastRow)) throw new DataScopeError('OUTSIDE_SELECTION', '请求的行与当前引用没有交集。请指定另一个 referenceId，或显式使用 scope=workbook 扩大行范围。', { requestedRange: input.range, selectedRange: context.range })
      if (selected && ![...selected].some((row) => row >= requested.firstRow && row <= requested.lastRow)) throw new DataScopeError('OUTSIDE_SELECTION', '请求范围没有包含用户选中的任何行。', { requestedRange: input.range, rowIds: context.rowIds })
      const columnNumbers = extraColumns.map(columnNumber)
      const range = extraColumns.length ? `${columnName(Math.min(requested.firstColumn, ...columnNumbers))}${requested.firstRow}:${columnName(Math.max(requested.lastColumn, ...columnNumbers))}${requested.lastRow}` : input.range
      // An explicit A1 request defines the requested columns; only selected rows remain scoped.
      return scope(await store.readRange({ ...input, range }), Array.from({ length: requested.lastColumn - requested.firstColumn + 1 }, (_, i) => requested.firstColumn + i))
    },
  }
}
