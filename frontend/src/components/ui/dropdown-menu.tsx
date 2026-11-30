import type { ComponentProps } from 'react'
import { Check } from '@/components/icons'
import { DropdownMenu as Primitive } from 'radix-ui'
import { cn } from '@/lib/utils'

export const DropdownMenu = Primitive.Root
export const DropdownMenuTrigger = Primitive.Trigger
export const DropdownMenuGroup = Primitive.Group

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Portal>
    <Primitive.Content
      data-slot="dropdown-menu-content"
      sideOffset={sideOffset}
      className={cn('z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-32 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md', className)}
      {...props}
    />
  </Primitive.Portal>
}

const itemClass = 'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0'

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item data-slot="dropdown-menu-item" className={cn(itemClass, className)} {...props} />
}

export function DropdownMenuCheckboxItem({ className, children, ...props }: ComponentProps<typeof Primitive.CheckboxItem>) {
  return <Primitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(itemClass, 'pr-8', className)} {...props}>
    {children}
    <Primitive.ItemIndicator className="absolute right-2 flex items-center">
      <Check aria-hidden="true" />
    </Primitive.ItemIndicator>
  </Primitive.CheckboxItem>
}
