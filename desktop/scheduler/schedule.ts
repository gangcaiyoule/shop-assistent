import type { TaskSchedule } from '../task-contract.js'

type WallTime = { year: number; month: number; day: number; hour: number; minute: number }
const formatters = new Map<string, Intl.DateTimeFormat>()

export function validTimezone(value: string) {
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return true } catch { return false }
}

function formatter(timezone: string) {
  let value = formatters.get(timezone)
  if (!value) {
    value = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    formatters.set(timezone, value)
  }
  return value
}

function wallTime(at: number, timezone: string): WallTime {
  const parts = Object.fromEntries(formatter(timezone).formatToParts(at).map((part) => [part.type, part.value]))
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute) }
}
const wallEpoch = (value: WallTime) => Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute)
const sameWall = (a: WallTime, b: WallTime) => wallEpoch(a) === wallEpoch(b)

/** Earliest occurrence on a local date; a DST gap advances to the next valid minute. */
function resolveWall(value: WallTime, timezone: string): number {
  const target = wallEpoch(value)
  const offsets = new Set([-2, -1, 0, 1, 2].map((days) => {
    const sample = target + days * 86_400_000
    return wallEpoch(wallTime(sample, timezone)) - sample
  }))
  const candidates = [...offsets].map((offset) => target - offset).sort((a, b) => a - b)
  const exact = candidates.filter((candidate) => sameWall(wallTime(candidate, timezone), value))
  if (exact.length) return exact[0]
  // For skipped wall times (spring forward), run once when the clock first passes the requested time.
  const start = candidates[0] - 180 * 60_000, end = candidates.at(-1)! + 180 * 60_000
  for (let at = start; at <= end; at += 60_000) {
    const local = wallTime(at, timezone)
    if (local.year === value.year && local.month === value.month && local.day === value.day && wallEpoch(local) >= target) return at
  }
  throw new Error('这个日期无法在所选时区安排执行。')
}

/** Always returns a future instant, so advancing after a run cannot replay the same schedule. */
export function nextScheduledAt(schedule: TaskSchedule, timezone: string, after: Date, anchor = after): string | undefined {
  const now = after.getTime()
  if (!Number.isFinite(now) || !validTimezone(timezone)) throw new Error('执行时间或时区无效。')
  if (schedule.kind === 'once') {
    const at = Date.parse(schedule.at)
    return Number.isFinite(at) && at > now ? new Date(at).toISOString() : undefined
  }
  if (schedule.kind === 'interval') {
    const duration = schedule.minutes * 60_000
    const start = anchor.getTime()
    const periods = Math.max(1, Math.floor((now - start) / duration) + 1)
    return new Date(start + periods * duration).toISOString()
  }
  const local = wallTime(now, timezone)
  const [hour, minute] = schedule.time.split(':').map(Number)
  for (let offset = 0; offset <= 8; offset += 1) {
    const calendar = new Date(Date.UTC(local.year, local.month - 1, local.day + offset))
    if (schedule.kind === 'weekly' && !schedule.days.includes(calendar.getUTCDay())) continue
    const at = resolveWall({ year: calendar.getUTCFullYear(), month: calendar.getUTCMonth() + 1, day: calendar.getUTCDate(), hour, minute }, timezone)
    if (at > now) return new Date(at).toISOString()
  }
  throw new Error('无法计算下一次执行时间。')
}

export function scheduleLabel(schedule: TaskSchedule): string {
  if (schedule.kind === 'once') return '仅执行一次'
  if (schedule.kind === 'interval') return `每 ${schedule.minutes} 分钟`
  if (schedule.kind === 'daily') return `每天 ${schedule.time}`
  const labels = ['日', '一', '二', '三', '四', '五', '六']
  return `每周${[...schedule.days].sort((a, b) => (a || 7) - (b || 7)).map((day) => labels[day]).join('、')} ${schedule.time}`
}

export function localDateTimeValue(instant: string, timezone: string): string {
  const value = wallTime(Date.parse(instant), timezone)
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${value.year}-${pad(value.month)}-${pad(value.day)}T${pad(value.hour)}:${pad(value.minute)}`
}

export function localDateTimeToISO(value: string, timezone: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match || !validTimezone(timezone)) throw new Error('请选择有效的日期、时间和时区。')
  const [, year, month, day, hour, minute] = match.map(Number)
  const wall = { year, month, day, hour, minute }
  const resolved = resolveWall(wall, timezone)
  if (!sameWall(wallTime(resolved, timezone), wall)) throw new Error('这个时间在所选时区不存在，请选择其他时间。')
  return new Date(resolved).toISOString()
}
