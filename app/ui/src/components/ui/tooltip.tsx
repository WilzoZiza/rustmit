"use client"

import * as React from "react"
import { cn } from "cn"
import { Tooltip as TooltipPrimitive } from "radix-ui"

// Tooltip do shadcn (Radix) que também aceita o jeito do Base UI usado pelos componentes do Dice UI:
// TooltipTrigger `render={<Botão/>}`, TooltipProvider `delay` e TooltipContent `container`.

function TooltipProvider({
  delayDuration,
  delay,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider> & { delay?: number }) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration ?? delay ?? 300}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  render,
  className,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger> & { render?: React.ReactElement<any> }) {
  if (render && React.isValidElement(render)) {
    const el = render as React.ReactElement<any>
    return (
      <TooltipPrimitive.Trigger data-slot="tooltip-trigger" asChild {...props}>
        {React.cloneElement(el, { className: cn(className, el.props.className) })}
      </TooltipPrimitive.Trigger>
    )
  }
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" className={className} {...props}>{children}</TooltipPrimitive.Trigger>
}

function TooltipContent({
  className,
  sideOffset = 6,
  container,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> & { container?: HTMLElement | null }) {
  return (
    <TooltipPrimitive.Portal container={container ?? undefined}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "chamfer-sm z-50 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md border bg-popover/95 px-2.5 py-1.5 text-xs text-balance text-popover-foreground shadow-lg backdrop-blur-md fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
