export type Scenario = { id: string; name: string; description: string }
export type Sale = { date: string; time_slot: string; units: number; orders: number; revenue: number }

export const demoProduct = '冰拿铁'
export const periodStart = '2026-11-13'
export const currentStart = '2026-11-20'
export const periodEnd = '2026-11-26'

export type DailySale = { date: string; units: number | null }
export type SalesOverview = { days: DailySale[]; previous: number | null; current: number | null; change: number | null }

export function displayDate(date: string) {
  return date.slice(5).replace('-', '/')
}

export function scenarioName(scenario: Scenario) {
  const [label, title] = scenario.name.split(' · ', 2)
  return { label, title: title ?? label, letter: label.replace(/^场景\s*/, '') }
}

export function summarizeSales(sales: Sale[]): SalesOverview {
  const unitsByDate = new Map<string, number>()
  for (const sale of sales) {
    if (Number.isFinite(sale.units)) unitsByDate.set(sale.date, (unitsByDate.get(sale.date) ?? 0) + sale.units)
  }

  const start = Date.parse(periodStart)
  const days = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(start + index * 86_400_000).toISOString().slice(0, 10)
    return { date, units: unitsByDate.get(date) ?? null }
  })
  const total = (period: DailySale[]) => period.every((day) => day.units !== null)
    ? period.reduce((sum, day) => sum + (day.units ?? 0), 0)
    : null
  const previous = total(days.slice(0, 7))
  const current = total(days.slice(7))
  const change = previous !== null && previous > 0 && current !== null ? (current - previous) / previous * 100 : null
  return { days, previous, current, change }
}
