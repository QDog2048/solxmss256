/** Small pieces of the d5 app: telemetry labels, amounts, summary rows. */
import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "cn";
import { formatSol } from "@/core";

/** Ordinary signatures per key (leaves 0 to 247); 8 in reserve for rotation. */
export const ORDINARY = 248;

export function Tag({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("d5-tag text-muted-foreground", className)}>
      {children}
    </span>
  );
}

/** Amount in SOL, exact decimals, fractional part more subdued. */
export function Sol({
  lamports,
  digits = 9,
  className,
  unit = true,
}: {
  lamports: bigint;
  digits?: number;
  className?: string;
  unit?: boolean;
}) {
  const s = formatSol(lamports, digits);
  const [i, f] = s.split(".");
  return (
    <span className={cn("tabular-nums", className)}>
      {i}
      {/* decimals in the "muted" tone (token) rather than opacity: never below secondary text contrast */}
      {f && <span className="text-muted-foreground">.{f}</span>}
      {unit && (
        <span className="ml-[0.3em] text-[0.62em] font-normal tracking-normal text-muted-foreground">
          SOL
        </span>
      )}
    </span>
  );
}

/**
 * Headline balance: all 9 decimals, never rounded (a vault at 0.00009 SOL must not show "0"). The
 * first four at heading size, the rest smaller; the size drops when the number is long
 * (1,234,567.123456789 fits in 320 px).
 */
export function BigSol({
  lamports,
  size: variant,
}: {
  lamports: bigint;
  size?: "card";
}) {
  const s = formatSol(lamports, 9);
  const [i, f = ""] = s.split(".");
  const len = s.length;
  // "card": fits in the 480 px column of the vault screen (448 px usable)
  const size =
    variant === "card"
      ? len > 16
        ? "text-[clamp(1.7rem,7vw,2.6rem)]"
        : len > 11
          ? "text-[clamp(2rem,8.5vw,3.1rem)]"
          : "text-[clamp(2.4rem,10vw,3.6rem)]"
      : len > 16
        ? "text-[clamp(1.9rem,4.2vw,3.4rem)]"
        : len > 11
          ? "text-[clamp(2.2rem,5vw,4rem)]"
          : "text-[clamp(2.6rem,6vw,4.6rem)]";
  return (
    <span className={cn("d5-display block leading-none tabular-nums", size)}>
      {i}
      {f && (
        <span className="text-muted-foreground">
          .{f.slice(0, 4)}
          {f.length > 4 && (
            <span className="text-[0.55em] tracking-normal">{f.slice(4)}</span>
          )}
        </span>
      )}
      <span className="ml-[0.3em] text-[0.62em] font-normal tracking-normal text-muted-foreground">
        SOL
      </span>
    </span>
  );
}

export function Row({
  k,
  children,
  strong,
  mono,
}: {
  k: ReactNode;
  children: ReactNode;
  strong?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/70 py-2.5 last:border-b-0">
      <dt className="shrink-0 text-[13px] text-muted-foreground">{k}</dt>
      <dd
        className={cn(
          "min-w-0 text-right text-[13px] tabular-nums",
          strong && "text-[15px] font-medium text-foreground",
          mono && "font-mono text-[12px] break-all",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

export function Section({
  title,
  tag,
  children,
  className,
  aside,
}: {
  title: ReactNode;
  tag?: ReactNode;
  children: ReactNode;
  className?: string;
  aside?: ReactNode;
}) {
  return (
    <section className={cn("border-b border-border", className)}>
      <header className="flex min-h-12 items-center justify-between gap-3 px-5">
        <h2 className="text-[13px] font-medium [font-stretch:110%] text-foreground">
          {title}
        </h2>
        <div className="flex items-center gap-3">
          {tag && <Tag>{tag}</Tag>}
          {aside}
        </div>
      </header>
      {children}
    </section>
  );
}

/** Copy: the icon briefly turns into a check mark, without changing width. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1400);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      aria-label={done ? "Copied" : label}
      onClick={() =>
        void navigator.clipboard?.writeText(value).then(() => setDone(true))
      }
      className="relative inline-grid size-8 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Copy
        className={cn(
          "col-start-1 row-start-1 size-3.5 transition-[opacity,scale,filter] duration-200",
          done && "scale-25 opacity-0 blur-[4px]",
        )}
      />
      <Check
        className={cn(
          "col-start-1 row-start-1 size-3.5 text-acid transition-[opacity,scale,filter] duration-200",
          !done && "scale-25 opacity-0 blur-[4px]",
        )}
      />
    </button>
  );
}

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export const pad3 = (n: number) => String(n).padStart(3, "0");

/** "Step 2 of 3" with three bars: simple, readable, same position at each step. */
export function Steps({ n, of = 3 }: { n: number; of?: number }) {
  return (
    <div className="flex items-center gap-3" aria-label={`Step ${n} of ${of}`}>
      <span className="flex gap-1" aria-hidden>
        {Array.from({ length: of }, (_, i) => (
          <span
            key={i}
            className={cn("h-1 w-6", i < n ? "bg-acid" : "bg-foreground/15")}
          />
        ))}
      </span>
      <span className="text-[12px] text-muted-foreground">
        Step {n} of {of}
      </span>
    </div>
  );
}
