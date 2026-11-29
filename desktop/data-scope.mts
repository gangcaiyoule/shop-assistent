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

/** A selection is applied before aggregation, including non-contiguous rows and hidden filter columns. */
export function scopedWorkbookStore(store: WorkbookStore, context: DataContext, extraColumns: string[] = []): WorkbookStore {
  const selected = context.rowIds ? new Set(context.rowIds) : undefined
  const selectedBounds = context.range ? bounds(context.range) : undefined
  async function scope(page: SheetPage): Promise<SheetPage> {
    if (context.revision && page.revision && context.revision !== page.revision) throw new Error('引用的数据已发生变化，请重新选择后再询问助手。')
    let filterRows = page.rows
    if (page.rows.length && context.filters?.some((filter) => !page.columns.some((column) => column.id === filter.columnId))) {
      filterRows = (await store.readRange({ fileId: context.fileId, sheetId: context.sheetId,
        range: `A${page.rows[0].excelRow}:${columnName(page.sheet.columnCount)}${page.rows.at(-1)!.excelRow}` })).rows
    }
    const visible = new Set(filterRows.filter((row) => matchesFilters(row, context.filters)).map((row) => row.excelRow))
    const columns = selectedBounds ? page.columns.filter((column) => (columnNumber(column.id) >= selectedBounds.firstColumn && columnNumber(column.id) <= selectedBounds.lastColumn) || extraColumns.includes(column.id)) : page.columns
    return { ...page, columns, rows: page.rows.filter((row) => visible.has(row.excelRow)
      && (!selected || selected.has(row.excelRow))
      && (!selectedBounds || (row.excelRow >= selectedBounds.firstRow && row.excelRow <= selectedBounds.lastRow)))
      .map((row) => ({ ...row, values: Object.fromEntries(columns.map(({ id }) => [id, row.values[id] ?? null])) })) }
  }
  return {
    saveSheet: store.saveSheet.bind(store), pickWorkbook: store.pickWorkbook.bind(store), previewSheet: store.previewSheet.bind(store),
    commitImport: store.commitImport.bind(store), discardPreview: store.discardPreview.bind(store), listWorkbooks: store.listWorkbooks.bind(store),
    readSheetPage: async (input) => scope(await store.readSheetPage(input)),
    readRange: async (input) => {
      const requested = bounds(input.range)
      const columnNumbers = extraColumns.map(columnNumber)
      const range = extraColumns.length ? `${columnName(Math.min(requested.firstColumn, ...columnNumbers))}${requested.firstRow}:${columnName(Math.max(requested.lastColumn, ...columnNumbers))}${requested.lastRow}` : input.range
      return scope(await store.readRange({ ...input, range }))
    },
  }
}
