import * as React from "react"
import { cn } from "cn"
import { Popover as PopoverPrimitive } from "radix-ui"
import { Button } from "@/components/ui/button"

function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 8,
  collisionPadding = 12,
  layout = "panel",
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & { layout?: "panel" | "list" }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        data-layout={layout}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 origin-(--radix-popover-content-transform-origin) bg-popover text-sm text-popover-foreground outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-[13px] leading-5 text-muted-foreground", className)}
      {...props}
    />
  )
}

function PopoverAction({ icon, label, description, trailing, className, ...props }: React.ComponentProps<"button"> & {
  icon: React.ReactNode
  label: string
  description?: string
  trailing?: React.ReactNode
}) {
  const descriptionId = React.useId()
  return (
    <Button type="button" variant="ghost" aria-label={label} aria-describedby={description ? descriptionId : undefined}
      className={cn("popover-action", className)} {...props}>
      {icon}
      <span className="popover-action-copy">
        <span>{label}</span>
        {description && <small id={descriptionId} title={description}>{description}</small>}
      </span>
      {trailing}
    </Button>
  )
}

export {
  Popover,
  PopoverAction,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
