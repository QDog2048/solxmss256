/**
 * Mobile menu panel (loaded on demand by MobileNav): ui/ Dialog (focus trap, Escape, click on the backdrop),
 * dropping down below the header. On close, focus returns to the menu button (finalFocus).
 * Two groups: the home page sections (down arrow on the home page, right arrow from another page)
 * and "Tools" (mono label, one link per tool with its description line, `aria-current` on the current page).
 */
import type { RefObject } from "react";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog.tsx";
import { NAV, TOOLS } from "./content.ts";

const arrowDown = "M8 3v10M4 9l4 4 4-4";
const arrowRight = "M3 8h10M9 4l4 4-4 4";

function Arrow({ d }: { d: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="size-4 shrink-0 text-faint"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

export default function MobileNavSheet({
  open,
  onOpenChange,
  trigger,
  current,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  current?: string;
}) {
  const base = current ? "/" : "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        id="d5-menu"
        finalFocus={trigger}
        showCloseButton={false}
        overlayClassName="top-16 z-30 bg-background/75 duration-200 supports-backdrop-filter:backdrop-blur-[2px]"
        className="top-16 left-0 z-30 block max-h-[calc(100dvh-4rem)] w-full max-w-none translate-x-0 translate-y-0 overflow-y-auto overscroll-contain rounded-none border-b border-border bg-background px-5 pt-1 pb-5 text-base ring-0 shadow-[0_24px_48px_-24px_rgb(0_0_0/0.9)] duration-200 data-open:zoom-in-100 data-open:slide-in-from-top-2 data-closed:zoom-out-100 data-closed:slide-out-to-top-2 data-closed:duration-150 sm:max-w-none"
      >
        <DialogTitle className="sr-only">Menu</DialogTitle>
        <nav aria-label="Sections">
          <ul className="grid">
            {NAV.map((n) => (
              <li key={n.id} className="border-b border-border">
                <a
                  href={`${base}#${n.id}`}
                  onClick={() => onOpenChange(false)}
                  className="flex h-14 items-center justify-between text-[17px] font-medium [font-stretch:112%] text-foreground"
                >
                  {n.label}
                  <Arrow d={current ? arrowRight : arrowDown} />
                </a>
              </li>
            ))}
            <li className="border-b border-border">
              <a
                href="/docs"
                aria-current={current === "/docs" ? "page" : undefined}
                onClick={() => onOpenChange(false)}
                className="flex h-14 items-center justify-between text-[17px] font-medium [font-stretch:112%] text-foreground"
              >
                Docs
                <Arrow d={arrowRight} />
              </a>
            </li>
            <li className="border-b border-border">
              <a
                href="/blog"
                aria-current={current?.startsWith("/blog") ? "page" : undefined}
                onClick={() => onOpenChange(false)}
                className="flex h-14 items-center justify-between text-[17px] font-medium [font-stretch:112%] text-foreground"
              >
                Blog
                <Arrow d={arrowRight} />
              </a>
            </li>
          </ul>
        </nav>
        <nav aria-labelledby="d5-menu-tools" className="pt-5">
          <h2 id="d5-menu-tools" className="d5-tag text-muted-foreground">
            [ Tools ]
          </h2>
          <ul className="mt-1 grid">
            {TOOLS.map((t) => {
              const here = t.href === current;
              return (
                <li key={t.href}>
                  <a
                    href={t.href}
                    aria-current={here ? "page" : undefined}
                    onClick={() => onOpenChange(false)}
                    className="flex min-h-14 items-center justify-between gap-4 py-2 text-foreground"
                  >
                    <span className="grid gap-0.5">
                      <span className="flex items-center gap-2 text-[17px] font-medium [font-stretch:112%]">
                        {t.label}
                        {here && (
                          <span
                            className="size-1.5 rounded-full bg-acid"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <span className="text-sm leading-5 text-muted-foreground">
                        {t.text}
                      </span>
                    </span>
                    <Arrow d={arrowRight} />
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      </DialogContent>
    </Dialog>
  );
}
