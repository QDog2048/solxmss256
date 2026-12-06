/**
 * Quantum exposure scanner: `client:load` island, the form is served in the Astro HTML.
 * - POST /api/scan (same origin, `connect-src 'self'`); the response is a ScanResult or an already-worded { error };
 * - the address goes in the fragment (`#a=…`), never in the request: no server sees it in a URL;
 *   a link with a fragment starts the scan on open;
 * - states: idle, loading (skeleton the size of the result), input error (below the field), service
 *   error (with "Try again"), result; the result appears below the form;
 * - "Protect" only for an exposed Solana wallet, with the devnet notice until mainnet launches.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, buttonVariants } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { Spinner } from "../ui/spinner.tsx";
import { fieldFor } from "./fieldState.ts";
import {
  FAMILY,
  SCOPE_LINE,
  advice,
  amount,
  canProtect,
  gradeLabel,
  gradeTone,
  headline,
  reasons,
  summary,
  usd,
  type ScanResult,
} from "./copy.ts";

const EXAMPLES = [
  { label: "Bitcoin genesis", address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" },
  { label: "vitalik.eth", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" },
  { label: "A Solana wallet", address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY" },
] as const;

/** networks read by the engine (scan/src/*.ts): keep in sync */
const CHECKED: Record<ScanResult["family"], string> = {
  bitcoin: "Bitcoin",
  evm: "Ethereum, Base, Arbitrum, Optimism, Polygon and BNB Chain",
  solana: "Solana",
};
const MAINNET = import.meta.env.PUBLIC_QV_CLUSTER === "mainnet";
const TIMEOUT_MS = 30_000;
const SHOWN = 6;

type State =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "invalid"; message: string }
  | { phase: "failed"; message: string; address: string }
  | { phase: "done"; result: ScanResult };

const readHash = () => {
  const m = /(?:^#|&)a=([^&]*)/.exec(location.hash);
  if (!m?.[1]) return "";
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return "";
  }
};
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export default function Scanner() {
  const [value, setValue] = useState("");
  const [state, setState] = useState<State>({ phase: "idle" });
  const [status, setStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const out = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const errId = useId();

  const react = (s: Parameters<typeof fieldFor>[0]) => {
    document.documentElement.dataset.scan = typeof s === "string" ? s : s.grade;
    fieldFor(s);
  };

  const run = useCallback(async (raw: string) => {
    const address = raw.trim();
    setValue(address);
    if (!address) {
      setState({ phase: "invalid", message: "Paste an address to scan." });
      setStatus("Paste an address to scan.");
      input.current?.focus();
      return;
    }
    inflight.current?.abort();
    const ctl = new AbortController();
    inflight.current = ctl;
    const timer = setTimeout(() => ctl.abort("timeout"), TIMEOUT_MS);
    setState({ phase: "loading" });
    setStatus("Scanning…");
    react("scanning");
    try {
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
        signal: ctl.signal,
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      const data = (await res.json().catch(() => null)) as (ScanResult & { error?: string }) | null;
      if (inflight.current !== ctl) return;
      if (!res.ok || !data || typeof data.grade !== "string") {
        // 429 without JSON: edge rate limit, before the scan API
        const message =
          data?.error ?? (res.status === 429 ? "Too many scans in a row. Wait a few seconds and try again." : "The scan service did not answer as expected. Try again in a minute.");
        // input error: below the field, to be fixed; service error: a button to retry
        if (res.status === 400 || res.status === 413 || res.status === 415) setState({ phase: "invalid", message });
        else setState({ phase: "failed", message, address });
        setStatus(message);
        react("error");
        return;
      }
      setState({ phase: "done", result: data });
      setStatus(`Grade ${data.grade}. ${headline(data)}.`);
      react(data);
      history.replaceState(null, "", `${location.pathname}#a=${encodeURIComponent(data.address)}`);
    } catch {
      if (inflight.current !== ctl) return;
      const message = ctl.signal.aborted
        ? "The scan took too long. Try again in a minute."
        : "The scan service did not answer. Check your connection and try again.";
      setState({ phase: "failed", message, address });
      setStatus(message);
      react("error");
    } finally {
      clearTimeout(timer);
      if (inflight.current === ctl) inflight.current = null;
    }
  }, []);

  // shared link: the scan starts on its own; so does a new fragment pasted in the same tab
  useEffect(() => {
    const go = () => {
      const a = readHash();
      if (a) void run(a);
    };
    go();
    addEventListener("hashchange", go);
    return () => removeEventListener("hashchange", go);
  }, [run]);

  // the result appears where it was requested: scroll it into view if it is below, then focus
  // goes to the heading (screen readers, keyboard) without scrolling a second time
  useEffect(() => {
    if (state.phase !== "done" && state.phase !== "loading") return;
    const el = out.current;
    if (!el) return;
    // skeleton then result in the same place: scroll only once, on loading, if the block starts
    // in the lower part of the screen (the result then replaces the skeleton without further movement)
    const r = el.getBoundingClientRect();
    if (state.phase === "loading" && r.top > innerHeight * 0.55) el.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
    if (state.phase === "done") title.current?.focus({ preventScroll: true });
  }, [state]);

  const again = () => {
    inflight.current?.abort();
    inflight.current = null;
    setState({ phase: "idle" });
    setStatus("");
    setValue("");
    react("idle");
    history.replaceState(null, "", location.pathname);
    form.current?.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    input.current?.focus({ preventScroll: true });
  };

  const loading = state.phase === "loading";
  const invalid = state.phase === "invalid";
  return (
    <div className="w-full">
      <form
        ref={form}
        role="search"
        aria-label="Scan an address"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(value);
        }}
      >
        <label htmlFor="scan-address" className="d5-tag block text-muted-foreground">
          Wallet address
        </label>
        <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row">
          <Input
            ref={input}
            id="scan-address"
            name="address"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (invalid) setState({ phase: "idle" });
            }}
            placeholder="bc1q…, 0x… or a Solana address"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            translate="no"
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errId : undefined}
            className="d5-num h-12 bg-background/80 px-4 text-[15px] tracking-[-0.01em] sm:h-14 md:text-[15px]"
          />
          <Button type="submit" size="lg" disabled={loading} className="h-12 min-w-[8.5rem] sm:h-14 sm:px-7">
            {/* two stacked labels: the width does not change between "Scan" and "Scanning…" */}
            <span className="grid place-items-center *:col-start-1 *:row-start-1">
              <span className={loading ? "invisible" : ""}>Scan</span>
              <span className={`flex items-center gap-2 ${loading ? "" : "invisible"}`} aria-hidden={!loading}>
                <Spinner className="size-4" aria-hidden="true" role="presentation" />
                Scanning…
              </span>
            </span>
          </Button>
        </div>
        {invalid && (
          <p id={errId} className="mt-2.5 flex items-start gap-2 text-sm leading-5 text-destructive-ink">
            <ErrorIcon />
            {state.message}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-x-1 gap-y-1">
          <span className="d5-tag mr-2 text-faint max-sm:mb-1 max-sm:basis-full">Try</span>
          {EXAMPLES.map((x) => (
            <button
              key={x.address}
              type="button"
              disabled={loading}
              onClick={() => void run(x.address)}
              className="d5-example"
            >
              {x.label}
            </button>
          ))}
        </div>
        <p className="mt-5 flex max-w-[52ch] items-start gap-2.5 text-[13px] leading-5 text-faint">
          <svg viewBox="0 0 16 16" className="mt-0.5 size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="3.25" y="7" width="9.5" height="6.5" rx="1" />
            <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
          </svg>
          Read-only: no key or phrase is ever asked for. The address is not stored, and links keep it after the #, out of server logs.
        </p>
      </form>

      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>

      <div ref={out} className="scroll-mt-24" aria-busy={loading}>
        {loading && <ResultSkeleton />}
        {state.phase === "failed" && (
          <div role="alert" className="mt-8 flex flex-col gap-4 border border-destructive/45 bg-[color-mix(in_oklch,var(--destructive)_8%,var(--card))] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <p className="flex items-start gap-2.5 text-[15px] leading-6 text-foreground">
              <ErrorIcon />
              {state.message}
            </p>
            <Button variant="outline" onClick={() => void run(state.address)} className="shrink-0">
              Try again
            </Button>
          </div>
        )}
        {state.phase === "done" && <Result r={state.result} titleRef={title} onAgain={again} onScan={(a) => void run(a)} />}
      </div>
    </div>
  );
}

function ErrorIcon() {
  return (
    <svg viewBox="0 0 16 16" className="mt-0.5 size-4 shrink-0 text-destructive" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75v4M8 10.9v.35" strokeLinecap="round" />
    </svg>
  );
}

function Section({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <section className={`border-t border-border px-5 py-5 sm:px-7 sm:py-6 ${className}`}>
      <h3 className="d5-tag text-muted-foreground">[ {label} ]</h3>
      {children}
    </section>
  );
}

function Result({ r, titleRef, onAgain, onScan }: { r: ScanResult; titleRef: React.RefObject<HTMLHeadingElement | null>; onAgain: () => void; onScan: (a: string) => void }) {
  const tone = gradeTone(r.grade);
  const [all, setAll] = useState(false);
  const shown = all ? r.holdings : r.holdings.slice(0, SHOWN);
  const why = reasons(r);
  const todo = advice(r);
  const owner = r.kind === "sol-safevaultq" ? r.facts.vault?.owner : undefined;
  const checked = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(r.checkedAt));
  return (
    <article aria-labelledby="scan-title" className="d5-result mt-8 bg-card" data-tone={tone}>
      <header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-5 gap-y-4 p-5 sm:gap-x-7 sm:p-7">
        <div className="d5-grade" data-tone={tone} aria-hidden="true">
          {r.grade}
        </div>
        <div className="min-w-0">
          <p className="d5-tag d5-grade-tag" data-tone={tone}>
            <span className="sr-only">Grade {r.grade}: </span>
            <span aria-hidden="true">Grade {r.grade} · </span>
            {gradeLabel(r)}
          </p>
          <h2 ref={titleRef} id="scan-title" tabIndex={-1} className="d5-h3 mt-2.5 outline-none sm:text-[1.625rem] sm:leading-[1.2]">
            {headline(r)}
          </h2>
          <p className="d5-body mt-2 max-w-[56ch] text-muted-foreground max-sm:hidden">{summary(r)}</p>
        </div>
        <p className="d5-body col-span-2 -mt-1 text-muted-foreground sm:hidden">{summary(r)}</p>
      </header>

      <div className="flex flex-col gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-7">
        <p className="min-w-0">
          <span className="d5-tag block text-faint">{FAMILY[r.family]} address</span>
          <span className="d5-num mt-1 block text-[13px] leading-5 break-all text-foreground" translate="no">
            {r.address}
          </span>
        </p>
        <CopyLink address={r.address} />
      </div>

      <Section label={r.kind === "sol-safevaultq" ? "In the vault" : "At stake"}>
        {r.holdings.length > 0 ? (
          <>
            <ul className="mt-3 divide-y divide-border">
              {shown.map((h, i) => (
                <li key={i} className="flex items-baseline justify-between gap-4 py-2.5">
                  <span className="min-w-0">
                    <span className="text-[15px] leading-5 font-medium">{h.symbol}</span>
                    <span className="ml-2 text-[13px] leading-5 text-muted-foreground">{h.network}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="d5-num block text-[13px] leading-5 text-muted-foreground">
                      {amount(h.amount)} {h.symbol.replace(" staked", "")}
                    </span>
                    <span className="block text-[15px] leading-5 tabular-nums">{h.usd === null ? "No price" : usd(h.usd)}</span>
                  </span>
                </li>
              ))}
            </ul>
            {r.holdings.length > SHOWN && (
              <Button variant="link" size="sm" className="mt-1 h-11 px-0" onClick={() => setAll((v) => !v)} aria-expanded={all}>
                {all ? "Show fewer" : `Show all ${r.holdings.length}`}
              </Button>
            )}
            <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-foreground/25 pt-3">
              <span className="text-[15px] font-medium">Total</span>
              {r.kind === "sol-safevaultq" ? (
                // vault: the protected amount in SOL (SOL + staked SOL); the $ value only as an indication
                <span className="text-right">
                  <span className="d5-total block tabular-nums" data-tone={tone}>
                    {amount(r.holdings.reduce((a, h) => a + h.amount, 0))} SOL
                  </span>
                  {r.totalUsd !== null && <span className="block text-[13px] leading-5 text-muted-foreground tabular-nums">{usd(r.totalUsd)}</span>}
                </span>
              ) : (
                <span className="d5-total tabular-nums" data-tone={tone}>
                  {r.totalUsd === null ? "No price available" : usd(r.totalUsd)}
                </span>
              )}
            </div>
          </>
        ) : (
          <p className="d5-body mt-3 text-muted-foreground">{r.unpricedTokens ? "No SOL or stablecoins." : "Nothing held right now."}</p>
        )}
        <ul className="d5-body mt-3 grid gap-1 text-muted-foreground">
          {r.unpricedTokens > 0 && (
            <li>
              Plus {r.unpricedTokens.toLocaleString("en-US")} other {r.unpricedTokens === 1 ? "token" : "tokens"}, counted but not priced.
            </li>
          )}
          {r.facts.failed?.length ? (
            <li className="text-foreground">
              {r.facts.failed.join(", ")} did not answer. The result may be incomplete.
            </li>
          ) : null}
          <li>Read on {CHECKED[r.family]}.</li>
        </ul>
      </Section>

      <Section label="Why">
        <ul className="mt-3 grid gap-2.5">
          {why.map((t) => (
            <li key={t} className="d5-point d5-body">
              {t}
            </li>
          ))}
        </ul>
      </Section>

      <Section label="What to do">
        <ul className="mt-3 grid gap-2.5">
          {todo.map((t) => (
            <li key={t} className="d5-point d5-body" data-tone="todo">
              {t}
            </li>
          ))}
        </ul>
        {canProtect(r) && (
          <div className="mt-5 flex flex-col gap-3 border border-acid/35 bg-[color-mix(in_oklch,var(--acid)_5%,var(--card))] p-4 sm:flex-row sm:items-center sm:gap-5">
            <a href="/app" className={buttonVariants({ size: "lg", className: "w-full shrink-0 sm:w-auto" })}>
              Protect
            </a>
            {!MAINNET && (
              <p className="text-[13px] leading-5 text-muted-foreground">
                The SafeVaultQ beta runs on devnet with test SOL. It cannot protect the SOL in this wallet yet: mainnet comes later.
              </p>
            )}
          </div>
        )}
        {owner && (
          <div className="mt-5 flex flex-col gap-3 border border-border p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
            <p className="min-w-0">
              <span className="d5-tag block text-faint">Owner wallet</span>
              <span className="d5-num mt-1 block text-[13px] leading-5 break-all" translate="no">
                {owner}
              </span>
            </p>
            <Button variant="outline" className="shrink-0" onClick={() => onScan(owner)}>
              Scan the owner
            </Button>
          </div>
        )}
        {(r.family === "bitcoin" || r.family === "evm") && <p className="mt-4 text-[13px] leading-5 text-faint">{SCOPE_LINE}</p>}
      </Section>

      <footer className="flex flex-col-reverse gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-7">
        <p className="d5-tag text-faint">
          Checked {checked} · prices are indicative
        </p>
        <Button variant="outline" onClick={onAgain} className="self-start sm:self-auto">
          Scan another address
        </Button>
      </footer>
    </article>
  );
}

/** "Copy link" briefly turns into a check mark, without changing width (two stacked labels). */
function CopyLink({ address }: { address: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-10 shrink-0 self-start sm:self-auto"
      onClick={async () => {
        const url = `${location.origin}${location.pathname}#a=${encodeURIComponent(address)}`;
        try {
          await navigator.clipboard.writeText(url);
          setDone(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setDone(false), 1600);
        } catch {
          /* clipboard denied: the link is already in the address bar */
        }
      }}
    >
      <span className="grid *:col-start-1 *:row-start-1">
        <span className={`flex items-center gap-1.5 transition-opacity duration-150 ${done ? "opacity-0" : ""}`}>
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1" strokeLinecap="round" />
          </svg>
          Copy link
        </span>
        <span className={`flex items-center justify-center gap-1.5 text-acid transition-opacity duration-150 ${done ? "" : "opacity-0"}`} aria-hidden={!done}>
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Copied
        </span>
      </span>
      <span className="sr-only" aria-live="polite">
        {done ? "Link copied" : ""}
      </span>
    </Button>
  );
}

/** Skeleton the size of a typical result (grade, title, 3 holding rows, 2 reasons, 1 tip). */
function ResultSkeleton() {
  return (
    <div className="d5-result mt-8 bg-card" aria-hidden="true">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-5 gap-y-4 p-5 sm:gap-x-7 sm:p-7">
        <Skeleton className="d5-grade border-transparent" />
        <div className="min-w-0">
          <Skeleton className="mt-0.5 h-3 w-44" />
          <Skeleton className="mt-4 h-6 w-[80%] sm:h-7" />
          <Skeleton className="mt-3 h-4 w-full max-sm:hidden" />
          <Skeleton className="mt-2 h-4 w-[70%] max-sm:hidden" />
        </div>
      </div>
      <div className="border-t border-border px-5 py-4 sm:px-7">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="mt-2 h-4 w-[75%]" />
      </div>
      <div className="border-t border-border px-5 py-5 sm:px-7 sm:py-6">
        <Skeleton className="h-3 w-24" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between py-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-8 w-24" />
          </div>
        ))}
      </div>
      <div className="border-t border-border px-5 py-5 sm:px-7 sm:py-6">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="mt-2 h-4 w-[85%]" />
        <Skeleton className="mt-4 h-4 w-[90%]" />
      </div>
      <div className="border-t border-border px-5 py-5 sm:px-7 sm:py-6">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="mt-2 h-4 w-[60%]" />
      </div>
    </div>
  );
}
