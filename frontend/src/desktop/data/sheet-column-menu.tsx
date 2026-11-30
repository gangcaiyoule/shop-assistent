import { useState, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Check, Filter, FilterX } from '@/components/icons'
import {
  ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuCheckboxItem,
  ContextMenuLabel, ContextMenuSeparator, ContextMenuItem,
} from '@/components/ui/context-menu'
import type { CellValue, Column, SheetFilter } from '../../../../desktop/data-contract'
import { formatCell } from './data-model'

export function SheetColumnMenu({ column, values, filters, disabled, onFilter, children }: {
  column: Column
  values: CellValue[]
  filters: SheetFilter[]
  disabled?: boolean
  onFilter?: (columnId: string, values: CellValue[] | null) => void
  children: ReactNode
}) {
  const [contextOpen, setContextOpen] = useState(false)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [search, setSearch] = useState('')
  const filter = filters.find((filter) => filter.columnId === column.id)
  const selected = filter?.op === 'in' ? filter.value : filter?.op === 'eq' ? [filter.value] : []
  const options = [...new Set([...values, ...selected])].filter((value) => formatCell(value).toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  function toggle(value: CellValue, checked: boolean) {
    onFilter?.(column.id, checked ? [...selected, value] : selected.filter((item) => item !== value))
  }
  const label = `按${column.label}筛选`
  const clear = () => onFilter?.(column.id, null)
  const active = Boolean(filter)
  return <ContextMenu onOpenChange={(open) => { setContextOpen(open); if (!open) setSearch('') }}>
    <ContextMenuTrigger asChild disabled={disabled || !onFilter}>
      <th scope="col" title={column.label} data-filtered={active || undefined} data-menu-open={contextOpen || dropdownOpen || undefined}>
        <span className="sheet-column-label">{column.label || column.id}</span>
        {onFilter && <DropdownMenu.Root open={dropdownOpen} onOpenChange={(open) => { setDropdownOpen(open); if (!open) setSearch('') }}>
          <DropdownMenu.Trigger asChild disabled={disabled}>
            <button type="button" className="sheet-filter-trigger" aria-label={label} title={label} onPointerDown={(event) => event.stopPropagation()}>
              <Filter size={13} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal><DropdownMenu.Content className="sheet-column-menu" align="start" sideOffset={8} onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenu.Label className="sheet-menu-label">{label}</DropdownMenu.Label>
            {values.length >= 12 && <input className="sheet-menu-search" aria-label={`搜索${column.label}可选值`} placeholder="搜索可选值…" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key !== 'Escape') event.stopPropagation() }} />}
            <DropdownMenu.Separator className="sheet-menu-separator" />
            <div className="sheet-menu-values">
              {options.map((value) => <DropdownMenu.CheckboxItem key={JSON.stringify(value)} className="sheet-menu-option" checked={selected.includes(value)}
                onSelect={(event) => event.preventDefault()} onCheckedChange={(checked) => toggle(value, checked)}>
                <span className="sheet-menu-check"><DropdownMenu.ItemIndicator><Check size={14} /></DropdownMenu.ItemIndicator></span>{value === null ? '（空白）' : formatCell(value)}
              </DropdownMenu.CheckboxItem>)}
              {!options.length && <span className="sheet-menu-empty">没有匹配的值</span>}
            </div>
            <DropdownMenu.Separator className="sheet-menu-separator" />
            <DropdownMenu.Item className="sheet-menu-option sheet-menu-clear" disabled={!active} onSelect={clear}><FilterX size={14} />清除此列筛选</DropdownMenu.Item>
          </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>}
        {children}
      </th>
    </ContextMenuTrigger>
    <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
      <ContextMenuLabel className="sheet-menu-label">{label}</ContextMenuLabel>
      {values.length >= 12 && <input className="sheet-menu-search" aria-label={`搜索${column.label}可选值`} placeholder="搜索可选值…" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key !== 'Escape') event.stopPropagation() }} />}
      <ContextMenuSeparator className="sheet-menu-separator" />
      <div className="sheet-menu-values">
        {options.map((value) => <ContextMenuCheckboxItem key={JSON.stringify(value)} checked={selected.includes(value)}
          onSelect={(event) => event.preventDefault()} onCheckedChange={(checked) => toggle(value, checked)}>
          {value === null ? '（空白）' : formatCell(value)}
        </ContextMenuCheckboxItem>)}
        {!options.length && <span className="sheet-menu-empty">没有匹配的值</span>}
      </div>
      <ContextMenuSeparator className="sheet-menu-separator" />
      <ContextMenuItem className="sheet-menu-clear" disabled={!active} onSelect={clear}><FilterX size={14} />清除此列筛选</ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
}
