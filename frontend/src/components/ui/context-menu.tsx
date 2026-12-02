import * as React from 'react'
import { ContextMenu as Primitive } from 'radix-ui'
import { Check } from '@/components/icons'
import { cn } from '@/lib/utils'

export const ContextMenu = Primitive.Root
export const ContextMenuTrigger = Primitive.Trigger
export const ContextMenuGroup = Primitive.Group

export function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Portal><Primitive.Content className={cn('sheet-column-menu', className)} {...props} /></Primitive.Portal>
}

export function ContextMenuCheckboxItem({ children, className, ...props }: React.ComponentProps<typeof Primitive.CheckboxItem>) {
  return <Primitive.CheckboxItem className={cn('sheet-menu-option', className)} {...props}>
    <span className="sheet-menu-check"><Primitive.ItemIndicator><Check size={14} /></Primitive.ItemIndicator></span>
    {children}
  </Primitive.CheckboxItem>
}

export function ContextMenuItem({ className, ...props }: React.ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item className={cn('sheet-menu-option', className)} {...props} />
}

export const ContextMenuLabel = Primitive.Label
export const ContextMenuSeparator = Primitive.Separator
