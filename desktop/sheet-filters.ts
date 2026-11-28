import type { Column, DataRow, SheetFilter } from './data-contract.js'

export function matchesFilters(row: DataRow, filters: SheetFilter[] = []) {
  return filters.every(({ columnId, op, value }) => {
    const actual = row.values[columnId] ?? null
    if (op === 'in') return value.includes(actual)
    if (op === 'eq') return actual === value
    if (op === 'neq') return actual !== value
    if (op === 'contains') return typeof actual === 'string' && typeof value === 'string' && actual.includes(value)
    if (typeof actual === 'number' && typeof value === 'number' || typeof actual === 'string' && typeof value === 'string') {
      return op === 'gte' ? actual >= value : actual <= value
    }
    return false
  })
}

export function describeFilters(columns: Column[], filters: SheetFilter[] = []) {
  if (!filters.length) return '引用范围内全部记录（未设置筛选条件）'
  const operators = { eq: '=', neq: '≠', gte: '≥', lte: '≤', contains: '包含', in: '属于' }
  return filters.map(({ columnId, op, value }) =>
    `${columns.find((column) => column.id === columnId)?.label || columnId} ${operators[op]} ${Array.isArray(value) ? value.length ? value.map((item) => item ?? '空白').join('、') : '未选择任何值' : value ?? '空白'}`,
  ).join('；')
}
