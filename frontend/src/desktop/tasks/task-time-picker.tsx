import { useState, type KeyboardEvent } from 'react'
import { Clock3 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const hours = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'))
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))

export function TaskTimePicker({ id, value, onChange, disabled, invalid, 'aria-describedby': describedBy }: {
  id: string; value: string; onChange: (value: string) => void; disabled?: boolean; invalid?: boolean; 'aria-describedby'?: string
}) {
  const [open, setOpen] = useState(false)
  const parts = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
  const hour = parts?.[1] ?? ''
  const minute = parts?.[2] ?? ''

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.altKey && event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
    } else if (parts && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const input = event.currentTarget
      const isMinute = (input.selectionStart ?? 0) > 2
      const limit = isMinute ? 60 : 24
      const next = String((Number(isMinute ? minute : hour) + (event.key === 'ArrowUp' ? 1 : -1) + limit) % limit).padStart(2, '0')
      onChange(isMinute ? `${hour}:${next}` : `${next}:${minute}`)
      requestAnimationFrame(() => input.setSelectionRange(isMinute ? 3 : 0, isMinute ? 5 : 2))
    }
  }

  return <Popover open={open && !disabled} onOpenChange={setOpen}>
    <InputGroup data-disabled={disabled || undefined}>
      <InputGroupInput id={id} type="text" inputMode="numeric" placeholder="HH:mm" maxLength={5} value={value}
        disabled={disabled} aria-invalid={invalid} aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)} onKeyDown={handleKeyDown}
        onBlur={(event) => {
          const match = /^([01]?\d|2[0-3]):([0-5]?\d)$/.exec(event.target.value)
          if (match) {
            const normalized = `${match[1].padStart(2, '0')}:${match[2].padStart(2, '0')}`
            if (normalized !== event.target.value) onChange(normalized)
          }
        }} />
      <InputGroupAddon align="inline-end">
        <PopoverTrigger asChild><InputGroupButton size="icon-sm" disabled={disabled} aria-label="选择执行时间">
          <Clock3 data-icon="inline-end" aria-hidden="true" />
        </InputGroupButton></PopoverTrigger>
      </InputGroupAddon>
    </InputGroup>
    <PopoverContent align="end" aria-label="选择执行时间" className="w-64 max-w-[calc(100vw-24px)]">
      <PopoverHeader><PopoverTitle>选择执行时间</PopoverTitle><PopoverDescription>24 小时制，精确到分钟</PopoverDescription></PopoverHeader>
      <FieldGroup className="flex-row gap-3">
        <Field>
          <FieldLabel htmlFor={`${id}-hour`}>小时</FieldLabel>
          <Select value={hour} onValueChange={(next) => onChange(`${next}:${minute || '00'}`)} disabled={disabled}>
            <SelectTrigger id={`${id}-hour`} className="w-full"><SelectValue placeholder="时" /></SelectTrigger>
            <SelectContent position="popper" align="start" className="max-h-60"><SelectGroup>
              {hours.map((hour) => <SelectItem key={hour} value={hour}>{hour}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-minute`}>分钟</FieldLabel>
          <Select value={minute} onValueChange={(next) => onChange(`${hour || '00'}:${next}`)} disabled={disabled}>
            <SelectTrigger id={`${id}-minute`} className="w-full"><SelectValue placeholder="分" /></SelectTrigger>
            <SelectContent position="popper" align="start" className="max-h-60"><SelectGroup>
              {minutes.map((minute) => <SelectItem key={minute} value={minute}>{minute}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </Field>
      </FieldGroup>
      <Button type="button" size="sm" onClick={() => setOpen(false)}>完成</Button>
    </PopoverContent>
  </Popover>
}
