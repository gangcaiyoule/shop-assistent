import ExcelJS from 'exceljs'
import type { SaveSheetInput, SheetSummary } from '../data-contract.js'
import { normalizeWorkbookForExcelJS } from './xlsx-compat.mjs'
import { WorkbookError } from './workbook-reader.mjs'

export async function editedWorkbook(bytes: Buffer, sheet: SheetSummary, input: SaveSheetInput) {
  const workbook = new ExcelJS.Workbook()
  const buffer = new Uint8Array(bytes).buffer
  await workbook.xlsx.load(await normalizeWorkbookForExcelJS(buffer) ?? buffer)
  // ExcelJS cannot recalculate formulas, including formulas on other sheets.
  let formulas = false
  workbook.eachSheet((page) => page.eachRow((row) => row.eachCell((cell) => {
    if (cell.type === ExcelJS.ValueType.Formula) formulas = true
  })))
  if (formulas) throw new WorkbookError('INVALID_RANGE', '这份工作簿含有公式，暂不支持编辑。请先在 Excel 中计算并将公式转为数值后重新导入。')
  const target = workbook.worksheets.find((entry) => String(entry.id) === sheet.sheetId)!
  for (const edit of input.edits) {
    const column = [...edit.columnId].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
    if (!Number.isInteger(edit.row) || edit.row <= sheet.headerRow || edit.row > sheet.headerRow + sheet.rowCount || column < 1 || column > sheet.columnCount) {
      throw new WorkbookError('INVALID_RANGE', '只能编辑已有数据行中的单元格。')
    }
    const cell = target.getCell(edit.row, column)
    if (cell.isMerged) throw new WorkbookError('INVALID_RANGE', '暂不支持编辑合并单元格。')
    const value = edit.value
    if (typeof value === 'number' && !Number.isFinite(value)) throw new WorkbookError('INVALID_RANGE', '金额和数量必须是有效数字。')
    if (cell.value instanceof Date && value !== null) {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
        throw new WorkbookError('INVALID_RANGE', '日期必须是有效的 YYYY-MM-DD。')
      }
      cell.value = new Date(`${value}T00:00:00Z`)
    } else cell.value = value
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}
