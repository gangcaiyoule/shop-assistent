import ExcelJS, { type Cell, type Worksheet } from 'exceljs'
import type { CellKind, CellValue, Column, DataErrorCode, SheetPage, SheetSummary } from '../data-contract.js'
import { calendarDate, normalizeWorkbookForExcelJS } from './xlsx-compat.mjs'

export class WorkbookError extends Error {
  constructor(readonly code: DataErrorCode, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'WorkbookError'
  }
}

const MAX_EXCEL_ROW = 1_048_576
const MAX_EXCEL_COLUMN = 16_384
const MAX_PAGE_ROWS = 500
const MAX_READ_CELLS = 100_000

type Scalar = CellValue | Date

function scalar(value: unknown): Scalar {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value === '' ? null : value
  if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') return value.error
  return null
}

function readCell(cell: Cell | undefined): Scalar {
  if (!cell || cell.type === ExcelJS.ValueType.Merge) return null
  // The formula value object omits falsy cached results, including zero and false.
  if (cell.type === ExcelJS.ValueType.Formula) return scalar(cell.result)
  const value = cell.value
  if (value && typeof value === 'object') {
    if ('richText' in value) return scalar(value.richText.map((part) => part.text).join(''))
    if ('text' in value) return scalar(value.text)
  }
  return scalar(value)
}

function displayValue(value: Scalar): CellValue {
  // Excel dates represent calendar dates. UTC conversion preserves the encoded day in every OS timezone.
  return value instanceof Date ? value.toISOString().slice(0, 10) : value
}

function valueKind(value: Exclude<Scalar, null>): CellKind {
  if (value instanceof Date) return 'date'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return value.length === 10 && calendarDate(value) ? 'date' : 'text'
}

function columnLabel(index: number): string {
  let result = ''
  while (index > 0) {
    index -= 1
    result = String.fromCharCode(65 + index % 26) + result
    index = Math.floor(index / 26)
  }
  return result
}

function columnIndex(label: string): number {
  let result = 0
  for (const letter of label) result = result * 26 + letter.charCodeAt(0) - 64
  return result
}

function parseRange(address: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/i.exec(address.trim())
  if (!match) throw new WorkbookError('INVALID_RANGE', '请输入单元格地址，例如 A18:G31。')
  const firstColumn = columnIndex(match[1].toUpperCase())
  const firstRow = Number(match[2])
  const lastColumn = columnIndex((match[3] ?? match[1]).toUpperCase())
  const lastRow = Number(match[4] ?? match[2])
  if (lastColumn > MAX_EXCEL_COLUMN || lastRow > MAX_EXCEL_ROW || lastColumn < firstColumn || lastRow < firstRow) {
    throw new WorkbookError('INVALID_RANGE', '单元格范围无效，请检查起点和终点。')
  }
  return { firstRow, lastRow, firstColumn, lastColumn }
}

export class WorksheetReader {
  readonly sheetId: string
  readonly suggestedHeaderRow: number
  private readonly lastRow: number
  private readonly columnCount: number
  private cachedColumns?: { headerRow: number; columns: Column[] }

  constructor(private readonly source: Worksheet) {
    this.sheetId = String(source.id)
    let firstRow = 0
    let lastRow = 0
    let columnCount = 0
    let headerRow = 0
    source.eachRow((row, excelRow) => {
      let textCount = 0
      row.eachCell((cell, index) => {
        const value = readCell(cell)
        if (value === null) return
        if (!firstRow) firstRow = excelRow
        lastRow = excelRow
        columnCount = Math.max(columnCount, index)
        if (typeof value === 'string' && value.trim()) textCount += 1
      })
      if (!headerRow && excelRow < firstRow + 20 && textCount >= 2) headerRow = excelRow
    })
    this.lastRow = lastRow
    this.columnCount = columnCount
    this.suggestedHeaderRow = headerRow || firstRow || 1
  }

  summary(headerRow = this.suggestedHeaderRow): SheetSummary {
    if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > Math.max(1, this.lastRow)) {
      throw new WorkbookError('INVALID_RANGE', '表头行超出工作表范围。')
    }
    return {
      sheetId: this.sheetId,
      name: this.source.name,
      headerRow,
      rowCount: Math.max(0, this.lastRow - headerRow),
      columnCount: this.columnCount,
    }
  }

  page(headerRow: number, offset: number, limit: number): SheetPage {
    if (!Number.isInteger(offset) || offset < 0 || offset > MAX_EXCEL_ROW ||
      !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_ROWS) {
      throw new WorkbookError('INVALID_RANGE', '读取页数无效，每次可读取 1 至 500 行。')
    }
    const sheet = this.summary(headerRow)
    const firstRow = headerRow + offset + 1
    const lastRow = Math.min(this.lastRow, firstRow + limit - 1)
    return this.readCells(sheet, firstRow, lastRow, 1, this.columnCount)
  }

  range(headerRow: number, address: string): SheetPage {
    const { firstRow, lastRow, firstColumn, lastColumn } = parseRange(address)
    if (lastRow > this.lastRow || lastColumn > this.columnCount) {
      throw new WorkbookError('INVALID_RANGE', '选区超出工作表的数据范围。')
    }
    return this.readCells(this.summary(headerRow), firstRow, lastRow, firstColumn, lastColumn)
  }

  private columns(headerRow: number): Column[] {
    if (this.cachedColumns?.headerRow === headerRow) return this.cachedColumns.columns
    const kinds: CellKind[] = Array(this.columnCount).fill('empty')
    this.source.eachRow((row, excelRow) => {
      if (excelRow <= headerRow) return
      row.eachCell((cell, index) => {
        const previous = kinds[index - 1]
        if (previous === 'mixed') return
        const value = readCell(cell)
        if (value === null) return
        const kind = valueKind(value)
        kinds[index - 1] = previous === 'empty' || previous === kind ? kind : 'mixed'
      })
    })
    const headers = this.source.findRow(headerRow)
    const columns = kinds.map((kind, index) => {
      const id = columnLabel(index + 1)
      const label = displayValue(readCell(headers?.findCell(index + 1)))
      return { id, label: label === null ? id : String(label), kind }
    })
    this.cachedColumns = { headerRow, columns }
    return columns
  }

  private readCells(sheet: SheetSummary, firstRow: number, lastRow: number, firstColumn: number, lastColumn: number): SheetPage {
    if (Math.max(0, lastRow - firstRow + 1) * (lastColumn - firstColumn + 1) > MAX_READ_CELLS) {
      throw new WorkbookError('INVALID_RANGE', '一次读取的单元格太多，请缩小选区或分页读取。')
    }
    const columns = this.columns(sheet.headerRow).slice(firstColumn - 1, lastColumn)
    const rows: SheetPage['rows'] = []
    for (let excelRow = firstRow; excelRow <= lastRow; excelRow += 1) {
      const row = this.source.findRow(excelRow)
      const values: Record<string, CellValue> = {}
      for (const [offset, column] of columns.entries()) {
        values[column.id] = displayValue(readCell(row?.findCell(firstColumn + offset)))
      }
      rows.push({ excelRow, values })
    }
    return { sheet, columns, rows }
  }
}

export type WorkbookReader = ReadonlyMap<string, WorksheetReader>

export async function readWorkbook(bytes: Buffer): Promise<WorkbookReader> {
  const input = new Uint8Array(bytes).buffer
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await normalizeWorkbookForExcelJS(input) ?? input)
  if (!workbook.worksheets.length) throw new Error('Workbook has no worksheets')
  const sheets = workbook.worksheets.map((source) => new WorksheetReader(source))
  return new Map(sheets.map((sheet) => [sheet.sheetId, sheet]))
}
