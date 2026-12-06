/**
 * Mobile home page menu: 44 px button aligned with the logo and with "Open app". The panel (ui/ Dialog,
 * ~41 KB gzip with its focus trap) is not in the initial JS: it loads on the first sign of intent (touch,
 * hover, keyboard focus) and opens on the first press. Focus trap, Escape and focus return: MobileNavSheet.
 * Opens in 200 ms, closes in 150 ms; with reduced motion, fade only (theme.css).
 */
import { lazy, Suspense, useRef, useState } from "react";

const load = () => import("./MobileNavSheet.tsx");
const Sheet = lazy(load);
/** no `cn` here: tailwind-merge (~10 KB gzip) would end up in the initial JS; the classes do not conflict */
const join = (...c: (string | false)[]) => c.filter(Boolean).join(" ");
const bar = "origin-center transition-[translate,rotate] duration-200 ease-[var(--ease-out)] [transform-box:fill-box]";

/**
 * `triggerClass`: button classes (ui/button variants + placement), merged server-side by the page.
 * `current`: page path when it is not the home page (anchors then point to `/#…`).
 */
export default function MobileNav({ triggerClass, current }: { triggerClass: string; current?: string }) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const prefetch = () => void load();
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={triggerClass}
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onPointerDown={prefetch}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        onClick={() => {
          setWanted(true);
          setOpen((o) => !o);
        }}
      >
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path className={join(bar, open && "translate-y-1 rotate-45")} d="M4 8h16" />
          <path className={join(bar, open && "-translate-y-1 -rotate-45")} d="M4 16h16" />
        </svg>
      </button>
      {wanted && (
        <Suspense fallback={null}>
          <Sheet open={open} onOpenChange={setOpen} trigger={trigger} current={current} />
        </Suspense>
      )}
    </>
  );
}
