import { useEffect, useState } from 'react'
import type { CellValue, DataReply } from '../../../../desktop/data-contract'

export type CellAddress = { row: number; column: number }
export type CellSelection = { anchor: CellAddress; focus: CellAddress }

export function excelColumnNumber(column: string) {
  let result = 0
  for (const letter of column) result = result * 26 + letter.charCodeAt(0) - 64
  return result
}

function excelColumnName(column: number) {
  let result = ''
  while (column > 0) {
    column -= 1
    result = String.fromCharCode(65 + (column % 26)) + result
    column = Math.floor(column / 26)
  }
  return result
}

export function boundsOf({ anchor, focus }: CellSelection) {
  return {
    top: Math.min(anchor.row, focus.row),
    bottom: Math.max(anchor.row, focus.row),
    left: Math.min(anchor.column, focus.column),
    right: Math.max(anchor.column, focus.column),
  }
}

export function excelRangeOf(selection: CellSelection) {
  const { top, bottom, left, right } = boundsOf(selection)
  const first = excelColumnName(left) + top
  const last = excelColumnName(right) + bottom
  return first === last ? first : first + ':' + last
}

export function selectionFromRange(range: string): CellSelection | null {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/i.exec(range)
  if (!match) return null
  const anchor = { row: Number(match[2]), column: excelColumnNumber(match[1].toUpperCase()) }
  const focus = match[3]
    ? { row: Number(match[4]), column: excelColumnNumber(match[3].toUpperCase()) }
    : anchor
  if ([anchor, focus].some((cell) => cell.row > 1048576 || cell.column > 16384)) return null
  return { anchor, focus }
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 10 })

export function formatCell(value: CellValue | undefined) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'number') return numberFormat.format(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  return value
}

export function dataMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback
  return error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') || fallback
}

export function useDataRequest<T>(request: (() => Promise<DataReply<T>>) | null, keepPrevious = false) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    request: () => Promise<DataReply<T>>
    attempt: number
    value?: T
    error?: string
  } | null>(null)

  useEffect(() => {
    if (!request) return
    const fetchData = request
    let active = true
    async function load() {
      try {
        const reply = await fetchData()
        if (!active) return
        setResult(reply.ok
          ? { request: fetchData, attempt, value: reply.data }
          : { request: fetchData, attempt, error: reply.error.message })
      } catch (error) {
        if (active) setResult({ request: fetchData, attempt, error: dataMessage(error, '无法读取工作表。') })
      }
    }
    void load()
    return () => { active = false }
  }, [request, attempt])

  const current = result?.request === request && result.attempt === attempt ? result : null
  return {
    value: current?.value ?? (keepPrevious ? result?.value : undefined),
    error: current?.error,
    loading: request !== null && current === null,
    retry: () => setAttempt((value) => value + 1),
  }
}
