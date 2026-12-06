/**
 * Recent activity, read on-chain: that of the displayed vault (below the stakes) and that of the whole protocol
 * ("Live" bar at the top, all types, no addresses). Each row opens the transaction on Solscan.
 */
import { useState } from "react";
import type { Address } from "@solana/kit";
import { ArrowUpRight } from "lucide-react";
import {
  CLUSTER,
  explorerTx,
  formatSol,
  useActivity,
  type Activity,
  type ActivityKind,
} from "@/core";
import { Skeleton } from "../ui/skeleton.tsx";
import { cn } from "cn";
import { useNow } from "./parts.tsx";

const LABEL: Record<ActivityKind, string> = {
  create: "Vault created",
  deposit: "Deposit",
  withdraw: "Withdraw",
  rotate: "Key renewed",
  close: "Vault closed",
  stake: "Stake",
  unstake: "Unstake started",
  collect: "Collect",
};
/**
 * Displayed direction: green ▲ for what adds or grows (creation, deposit, stake,
 * collect, key renewed), red ▼ for what leaves or stops (withdrawal, unstake, close).
 */
const UP: Record<ActivityKind, boolean> = {
  create: true,
  deposit: true,
  stake: true,
  collect: true,
  rotate: true,
  withdraw: false,
  unstake: false,
  close: false,
};

function Move({ a, className }: { a: Activity; className?: string }) {
  const up = UP[a.kind];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 tabular-nums",
        up ? "text-acid" : "text-destructive",
        className,
      )}
    >
      <span aria-hidden className="text-[0.8em]">
        {up ? "▲" : "▼"}
      </span>
      <span className="sr-only">{up ? "in" : "out"}</span>
      {a.amount !== null && <>{formatSol(a.amount, 4)} SOL</>}
    </span>
  );
}

function ago(now: number, t: number | null): string {
  if (t === null) return "";
  const s = Math.max(0, Math.round(now / 1000 - t));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function Rows({
  items,
  error,
  empty,
}: {
  items: Activity[] | null;
  error: boolean;
  empty: string;
}) {
  const now = useNow(30_000);
  if (error && !items)
    return (
      <p className="px-4 py-4 text-[13px] text-muted-foreground">
        Activity could not be loaded. It will retry in a minute.
      </p>
    );
  if (!items)
    return (
      <div className="flex flex-col gap-3 px-4 py-4" aria-busy="true">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  if (items.length === 0)
    return (
      <p className="px-4 py-4 text-[13px] text-muted-foreground">{empty}</p>
    );
  return (
    <ul>
      {items.map((a) => (
        <li
          key={a.signature}
          className="border-b border-border last:border-b-0"
        >
          <a
            href={explorerTx(a.signature)}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex min-h-12 items-center justify-between gap-3 px-4 py-2 transition-colors hover:bg-foreground/[0.04]"
            aria-label={`${LABEL[a.kind]}${a.amount !== null ? ` ${formatSol(a.amount, 4)} SOL` : ""}, ${ago(now, a.time)}. Open in Solscan`}
          >
            <span className="flex min-w-0 flex-col">
              <span className="text-[14px]">{LABEL[a.kind]}</span>
              <span className="text-[12px] text-muted-foreground">
                {ago(now, a.time)}
              </span>
            </span>
            <span className="flex items-center gap-2">
              <Move a={a} className="text-[14px]" />
              <ArrowUpRight
                className="size-3.5 text-muted-foreground transition-colors group-hover:text-foreground"
                aria-hidden
              />
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Activity of the displayed vault, below the stakes. */
export function ActivityPanel({
  vault,
  refreshKey,
}: {
  vault: Address;
  refreshKey?: unknown;
}) {
  // 3 at first, then "Load more" by 5; a protected action = 2 transactions,
  // hence 20 signatures read per page and enough pages to fill the list
  const [count, setCount] = useState(3);
  const mine = useActivity(
    vault,
    count,
    20,
    refreshKey,
    undefined,
    Math.ceil(count / 8) + 1,
  );
  // Read is due from the click's render (not after the effect): the button never disappears between "Load more" and
  // "Loading…", otherwise the page shrinks for a frame and the screen jumps.
  const fetching = mine.items !== null && !mine.error && mine.forMax < count;
  const more = mine.items !== null && mine.items.length >= count;
  return (
    <section aria-labelledby="activity-h" className="flex flex-col gap-2">
      <h2 id="activity-h" className="px-1 text-[13px] text-muted-foreground">
        Recent activity
      </h2>
      <div className="border border-border bg-card/70 backdrop-blur-md">
        <Rows
          items={mine.items}
          error={mine.error}
          empty="Nothing yet. Your deposits and withdrawals will show here."
        />
        {(more || fetching) && (
          <button
            type="button"
            onClick={() => setCount((c) => c + 5)}
            disabled={fetching}
            className="flex min-h-11 w-full items-center justify-center border-t border-border text-[13px] text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground disabled:cursor-wait"
          >
            {fetching ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * "Live activity" bar below the top bar: all movements of all vaults (creation, deposit, withdrawal,
 * stake, unstake, collect, key renewed, close), with no address. Scrolls continuously; pauses on hover; with
 * reduced motion, it is scrolled by hand.
 */
export function LiveBar() {
  const now = useNow(30_000);
  const all = useActivity(CLUSTER.programId, 12, 40);
  const items = all.items ?? [];
  const row = (keyPrefix: string, hidden: boolean) =>
    items.map((a) => (
      <a
        key={keyPrefix + a.signature}
        href={explorerTx(a.signature)}
        target="_blank"
        rel="noopener noreferrer"
        tabIndex={hidden ? -1 : undefined}
        aria-hidden={hidden || undefined}
        className="flex h-9 shrink-0 items-center gap-2 px-4 text-[12px] whitespace-nowrap transition-colors hover:text-foreground"
      >
        <span className="text-foreground/90">{LABEL[a.kind]}</span>
        <Move a={a} />
        <span className="text-muted-foreground">{ago(now, a.time)}</span>
        <span aria-hidden className="pl-2 text-foreground/20">
          /
        </span>
      </a>
    ));
  return (
    <div
      className="svq-ticker-wrap relative z-20 flex h-9 items-center border-b border-border bg-background/80 backdrop-blur-md"
      role="region"
      aria-label="Live activity on SafeVaultQ"
    >
      <span className="flex h-full shrink-0 items-center gap-2 border-r border-border bg-background px-3 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase sm:px-4">
        Live activity
      </span>
      <div className="min-w-0 flex-1 overflow-hidden motion-reduce:overflow-x-auto">
        {items.length === 0 ? (
          <p className="px-4 text-[12px] text-muted-foreground">
            {all.items
              ? "No activity yet."
              : all.error
                ? "Live activity could not be loaded."
                : "Loading activity…"}
          </p>
        ) : (
          <div
            className="svq-ticker flex w-max text-muted-foreground"
            style={{
              ["--svq-ticker-duration" as string]: `${Math.max(30, items.length * 6)}s`,
            }}
          >
            {row("a", false)}
            {row("b", true)}
          </div>
        )}
      </div>
    </div>
  );
}
