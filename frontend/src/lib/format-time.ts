const DAY = 86_400_000

function startOfDay(value: number) {
  const day = new Date(value)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/**
 * Conversation rows are scanned, not read, so the trailing stamp has to resolve
 * at a glance: a clock time today, then day counts, then weeks.
 */
export function shortTime(iso: string, now = Date.now()): string {
  const at = new Date(iso).getTime()
  if (!Number.isFinite(at)) return ''
  const elapsedDays = Math.round((startOfDay(now) - startOfDay(at)) / DAY)
  if (elapsedDays <= 0) {
    return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  if (elapsedDays === 1) return '昨天'
  if (elapsedDays < 7) return `${elapsedDays} 天`
  if (elapsedDays < 14) return '1 周'
  if (elapsedDays < 56) return `${Math.floor(elapsedDays / 7)} 周`
  const date = new Date(at)
  return `${date.getMonth() + 1}-${date.getDate()}`
}
