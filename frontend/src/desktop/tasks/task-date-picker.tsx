import { useState } from 'react'
import { CalendarDays } from '@/components/icons'
import { TZDate } from 'react-day-picker'
import { zhCN } from 'react-day-picker/locale'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { localDateTimeValue, validTimezone } from '../../../../desktop/scheduler/schedule'

export function TaskDatePicker({ id, value, onChange, timezone, disabled, invalid }: {
  id: string; value: string; onChange: (value: string) => void; timezone: string; disabled?: boolean; invalid?: boolean
}) {
  const [open, setOpen] = useState(false)
  const validZone = validTimezone(timezone)
  const zone = validZone ? timezone : 'Asia/Shanghai'
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  // Noon in the task's timezone keeps calendar selection independent of the computer's timezone and DST midnight changes.
  const date = parts ? new TZDate(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12, 0, 0, zone) : undefined
  const today = new TZDate(Date.now(), zone)
  const label = date ? new Intl.DateTimeFormat('zh-CN', { timeZone: zone, year: 'numeric', month: 'long', day: 'numeric' }).format(date) : '选择日期'
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button id={id} type="button" variant="outline" className="w-full justify-start" disabled={disabled || !validZone}
      aria-invalid={invalid} aria-describedby="task-once-at-error" aria-label={`执行日期：${label}`}>
      <CalendarDays data-icon="inline-start" /><span className="truncate">{label}</span>
    </Button></PopoverTrigger>
    <PopoverContent align="start" aria-label="选择执行日期" className="w-auto gap-0 p-0">
      <PopoverHeader className="px-3 pt-3"><PopoverTitle>选择执行日期</PopoverTitle><PopoverDescription>{timezone}</PopoverDescription></PopoverHeader>
      <Calendar mode="single" required selected={date} defaultMonth={date ?? today} today={today} timeZone={zone} locale={zhCN}
        captionLayout="dropdown" startMonth={new TZDate(2000, 0, 1, zone)} endMonth={new TZDate(today.getFullYear() + 10, 11, 31, zone)}
        formatters={{ formatMonthDropdown: (month) => `${month.getMonth() + 1}月` }}
        autoFocus onSelect={(selected) => { if (selected) { onChange(localDateTimeValue(selected.toISOString(), zone).slice(0, 10)); setOpen(false) } }} />
    </PopoverContent>
  </Popover>
}
