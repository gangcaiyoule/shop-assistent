import type { DashboardData } from './dashboard-contract.js'

export type CellValue = string | number | boolean | null
export type CellKind = 'text' | 'number' | 'date' | 'boolean' | 'mixed' | 'empty'

export type SheetRef = { fileId: string; sheetId: string }
export type RangeRef = SheetRef & { range: string }
export type SheetFilter = { columnId: string } & (
  | { op: 'eq' | 'neq' | 'gte' | 'lte' | 'contains'; value: CellValue }
  | { op: 'in'; value: CellValue[] }
)
export type DataContext = SheetRef & { range?: string; filters?: SheetFilter[]; rowCount?: number; revision?: string; rowIds?: number[] }
export type EditCell = { row: number; columnId: string; value: CellValue }
export type SaveSheetInput = SheetRef & { revision: string; edits: EditCell[] }

export type Column = { id: string; label: string; kind: CellKind }
export type DataRow = { excelRow: number; values: Record<string, CellValue> }
export type SheetSummary = {
  sheetId: string
  name: string
  headerRow: number
  rowCount: number
  columnCount: number
}
export type WorkbookSummary = {
  fileId: string
  fileName: string
  importedAt: string
  revision?: string
  sheets: SheetSummary[]
}
export type ImportPreview = {
  previewId: string
  fileName: string
  sizeBytes: number
  sheets: SheetSummary[]
}
export type SheetPage = {
  revision?: string
  matchedRows?: number
  totals?: Record<string, number>
  choices?: Record<string, CellValue[]>
  sheet: SheetSummary
  columns: Column[]
  rows: DataRow[]
}
export type SheetImportOptions = { sheetId: string; headerRow: number }
export type PreviewSheetInput = { previewId: string } & SheetImportOptions
export type CommitImportInput = { previewId: string; sheets: SheetImportOptions[] }
export type SheetPageInput = SheetRef & { offset: number; limit: number; includeSummary?: boolean; filters?: SheetFilter[] }
export type PreviewRef = { previewId: string }

export type DataErrorCode = 'INVALID_FILE' | 'PREVIEW_EXPIRED' | 'NOT_FOUND'
  | 'INVALID_RANGE' | 'READ_FAILED' | 'WRITE_FAILED'
export type DataReply<T> = { ok: true; data: T }
  | { ok: false; error: { code: DataErrorCode; message: string } }

export type DesktopData = {
  saveSheet(input: SaveSheetInput): Promise<DataReply<WorkbookSummary>>
  pickWorkbook(): Promise<DataReply<ImportPreview | null>>
  previewSheet(input: PreviewSheetInput): Promise<DataReply<SheetPage>>
  commitImport(input: CommitImportInput): Promise<DataReply<WorkbookSummary>>
  discardPreview(input: PreviewRef): Promise<DataReply<null>>
  listWorkbooks(): Promise<DataReply<WorkbookSummary[]>>
  readSheetPage(input: SheetPageInput): Promise<DataReply<SheetPage>>
  readRange(input: RangeRef): Promise<DataReply<SheetPage>>
  dashboard(): Promise<DataReply<DashboardData>>
}

export type WorkbookStore = {
  saveSheet(input: SaveSheetInput): Promise<WorkbookSummary>
  pickWorkbook(filePath: string): Promise<ImportPreview>
  previewSheet(input: PreviewSheetInput): Promise<SheetPage>
  commitImport(input: CommitImportInput): Promise<WorkbookSummary>
  discardPreview(input: PreviewRef): Promise<null>
  listWorkbooks(): Promise<WorkbookSummary[]>
  readSheetPage(input: SheetPageInput): Promise<SheetPage>
  readRange(input: RangeRef): Promise<SheetPage>
}

export type QueryResult = {
  scope?: string
  revisions?: Record<string, string>
  resultId: string
  columns: { key: string; label: string; kind: CellKind; unit?: string }[]
  rows: Record<string, CellValue>[]
  sources: RangeRef[]
}
export type ChartSeriesSpec = {
  yKey: string
  label?: string
  type?: 'line' | 'bar'
  axis?: 'left' | 'right'
  unit?: string
  stack?: string
  panelId?: string
}
export type ChartPanelSpec = { id: string; title?: string }
export type ChartSpec = {
  resultId: string
  type: 'line' | 'bar' | 'combo'
  title: string
  xKey: string
  yKey: string
  seriesKey?: string
  orientation?: 'vertical' | 'horizontal'
  series?: ChartSeriesSpec[]
  panels?: ChartPanelSpec[]
}
export type Period = {
  from: string
  to: string
  total: number | null
  daysPresent: number
  daysExpected: number
}
export type ChartComparison = {
  baseline: Period
  current: Period
  absoluteChange: number | null
  percentChange: number | null
  unit?: string
}
export type ChartPayload = {
  chartId: string
  spec: ChartSpec
  result: QueryResult
  comparison?: ChartComparison
}
