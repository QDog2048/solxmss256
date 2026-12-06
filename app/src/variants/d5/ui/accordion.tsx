import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { cn } from "cn"

function Accordion({ className, ...props }: AccordionPrimitive.Root.Props) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn(
        "flex w-full flex-col border-t border-border",
        className
      )}
      {...props}
    />
  )
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn("border-b border-border", className)}
      {...props}
    />
  )
}

function AccordionTrigger({
  className,
  children,
  ...props
}: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group/accordion-trigger relative flex min-h-14 flex-1 items-center justify-between gap-6 py-4 text-left text-base leading-6 font-medium [font-stretch:108%] text-foreground/90 transition-colors duration-150 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:text-[17px]",
          className
        )}
        {...props}
      >
        {children}
        {/* a single rotating chevron (200 ms, same curve as the panel); acid when the answer is open */}
        <svg
          data-slot="accordion-trigger-icon"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
          className="pointer-events-none size-4 shrink-0 text-muted-foreground transition-[rotate,color] duration-200 ease-[var(--ease-out)] group-aria-expanded/accordion-trigger:rotate-180 group-aria-expanded/accordion-trigger:text-acid"
        >
          <path d="M3.5 6l4.5 4.5L12.5 6" />
        </svg>
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({
  className,
  children,
  ...props
}: AccordionPrimitive.Panel.Props) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className="h-(--accordion-panel-height) overflow-hidden text-[15px] leading-[1.65] text-muted-foreground transition-[height,opacity] duration-220 ease-[var(--ease-out)] data-ending-style:h-0 data-ending-style:opacity-0 data-ending-style:duration-180 data-starting-style:h-0 data-starting-style:opacity-0"
      {...props}
    >
      <div
        className={cn(
          "max-w-[64ch] pt-0 pb-6 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
          className
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
