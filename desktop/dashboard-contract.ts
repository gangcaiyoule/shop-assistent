export type DashboardWorkbook = {
  fileId: string
  fileName: string
  importedAt: string
  revision?: string
}

export type DashboardChange = {
  current: number
  previous: number | null
  changePercent: number | null
}

export type DashboardDayPoint = {
  date: string
  value: number
}

export type DashboardRevenue = DashboardChange & {
  /** The seven calendar days ending at dataAsOf, in ascending date order. */
  recent: DashboardDayPoint[]
}

export type DashboardProductSales = {
  productId: string
  name: string
  units: number
  revenue: number
}

export type DashboardSalesWindow = {
  days: number
  items: DashboardProductSales[]
}

export type DashboardInventoryItem = {
  materialId: string
  name: string
  unit: string
  quantity: number
  dailyUsage: number | null
  daysRemaining: number | null
  low: boolean
}

export type DashboardMaterials = {
  asOf: string
  lowThresholdDays: number
  lowCount: number
  totalCount: number
  items: DashboardInventoryItem[]
}

export type DashboardRepeatItem = {
  productId: string
  name: string
  /** Percentage in the range 0–100. */
  rate: number
  repeatBuyers: number
  firstBuyers: number
}

export type DashboardRepeat = {
  simulated: true
  label: '示意数据'
  definition: string
  storeRate: number | null
  items: DashboardRepeatItem[]
}

export type DashboardSnapshot = {
  state: 'ready'
  workbook: DashboardWorkbook
  dataAsOf: string
  previousWeekday: string | null
  revenue: DashboardRevenue
  netUnits: DashboardChange
  salesWindows: DashboardSalesWindow[]
  repeat: DashboardRepeat
  materials: DashboardMaterials
}

export type DashboardEmpty = {
  state: 'empty'
  message: string
}

export type DashboardIncompatible = {
  state: 'incompatible'
  workbook: DashboardWorkbook
  missing: string[]
  message: string
}

export type DashboardData = DashboardSnapshot | DashboardEmpty | DashboardIncompatible
