/**
 * Action card: a single centered card, three tabs
 * (Deposit, Withdraw, Stake), rare actions in "⋯" or on the stake row. Each form shows
 * only what is needed to decide (amount, what arrives, fees, destination); the technical detail
 * (leaf, network fee, slot, full vault and validator addresses) is in "More details".
 * The summary stays before signing: net amount, fees read on-chain, full destination
 * (the field shows it in full as soon as it is changed; "More details" always shows it).
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { address, type Address } from "@solana/kit";
import { ArrowLeft, ChevronDown, Ellipsis } from "lucide-react";
import {
  clearPending,
  depositRoom,
  feeOf,
  formatBps,
  formatSol,
  isAddress,
  MAX_STAKE_ACCOUNTS,
  MIN_DELEGATION_LAMPORTS,
  parseSol,
  plan,
  shortAddress,
  validators as loadValidators,
  VAULT_RENT_LAMPORTS,
  withdrawable,
  type ActionInput,
  type Config,
  type useFlow,
  type Validator,
  type VaultView,
} from "@/core";
import type { Step } from "@qv/sdk";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../ui/collapsible.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { cn } from "cn";
import { FlowTrack } from "./FlowTrack.tsx";
import { CreatePhrase, EnterPhrase, type PhraseCopy } from "./Phrase.tsx";
import { CopyButton, ORDINARY, pad3, Row, Sol, useNow } from "./parts.tsx";

export type Kind =
  | "deposit"
  | "withdraw"
  | "stake"
  | "unstake"
  | "collect"
  | "rotate"
  | "close"
  | "rescue"
  | "cancelrescue";
/** Always-visible tabs; the other actions open from "⋯" or from a stake. */
export const TABS: Kind[] = ["deposit", "withdraw", "stake"];
export const LABEL: Record<Kind, string> = {
  deposit: "Deposit",
  withdraw: "Withdraw",
  stake: "Stake",
  unstake: "Unstake",
  collect: "Collect",
  rotate: "Renew protection key",
  close: "Close vault",
  rescue: "Rescue phrase",
  cancelrescue: "Cancel rescue request",
};
/** Actions that require the 24-word phrase (post-quantum signature). */
export const NEEDS_PHRASE: Record<Kind, boolean> = {
  deposit: false,
  withdraw: true,
  stake: true,
  unstake: true,
  collect: false,
  rotate: true,
  close: true,
  rescue: true,
  cancelrescue: true,
};

/** Base fee of a Solana transaction (one signature): 5,000 lamports. */
const BASE_TX_FEE = 5_000n;
/** Reserve left in the wallet on a deposit "Max", for network fees. */
const WALLET_RESERVE = 10_000_000n;

type Flow = ReturnType<typeof useFlow>;
interface Active {
  kind: Kind;
  pq: boolean;
  leaf: number | null;
  titles: string[];
  prepare: () => Promise<Step[]>;
  done: string;
}

export function describe(i: ActionInput): string {
  switch (i.kind) {
    case "withdraw":
      return `Withdraw ${formatSol(i.amount)} SOL to ${shortAddress(i.destination)}`;
    case "close":
      return `Close the vault, funds to ${shortAddress(i.destination)}`;
    case "stake":
      return `Stake ${formatSol(i.amount)} SOL with ${shortAddress(i.vote)}`;
    case "deactivate":
      return `Unstake stake ${i.index + 1}`;
  }
}

// ------------------------------------------------------------------ form pieces

/** Phrase not entered yet: the main button asks for it, like "Connect wallet" on a swap. */
const Gate = createContext<{ locked: boolean; onUnlock: () => void }>({
  locked: false,
  onUnlock: () => {},
});

function Submit({
  children,
  disabled,
  onClick,
  variant,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  variant?: "destructive";
}) {
  const g = useContext(Gate);
  if (g.locked)
    return (
      <Button size="lg" className="w-full" onClick={g.onUnlock}>
        Enter 24 words
      </Button>
    );
  return (
    <Button
      size="lg"
      className="w-full"
      variant={variant}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Large amount field, swap style: label, clickable balance (Max), amount, unit. */
export function AmountBox({
  id,
  label,
  value,
  onChange,
  error,
  max,
  maxLabel,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (s: string) => void;
  error?: string | null;
  max: bigint | null;
  maxLabel: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className={cn(
          "border bg-background/70 px-4 pt-3 pb-2 transition-colors",
          error
            ? "border-destructive"
            : "border-border focus-within:border-foreground/45",
        )}
      >
        <div className="flex min-h-6 items-center justify-between gap-3">
          <label htmlFor={id} className="text-[13px] text-muted-foreground">
            {label}
          </label>
          {max !== null && (
            <button
              type="button"
              onClick={() => onChange(formatSol(max))}
              className="-my-2 min-h-11 font-mono text-[12px] text-muted-foreground tabular-nums transition-colors hover:text-acid"
            >
              {maxLabel} {formatSol(max, 4)} ·{" "}
              <span className="text-foreground">Max</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0.00"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${id}-err` : undefined}
            className="h-14 border-0 bg-transparent px-0 text-[32px] font-light tabular-nums shadow-none [font-stretch:110%] focus-visible:ring-0 md:text-[32px] dark:bg-transparent"
          />
          <span className="shrink-0 font-mono text-sm text-muted-foreground">
            SOL
          </span>
        </div>
      </div>
      {error && (
        <p id={`${id}-err`} className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Visible row below the field (what matters for deciding). */
export function Line({
  k,
  children,
  strong,
}: {
  k: ReactNode;
  children: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="flex min-h-7 items-baseline justify-between gap-4 text-[14px]">
      <span className="text-muted-foreground">{k}</span>
      <span
        className={cn(
          "min-w-0 text-right tabular-nums",
          strong && "text-[16px] font-medium text-foreground",
        )}
      >
        {children}
      </span>
    </div>
  );
}

/** "More details": everything else, collapsed by default. */
export function Details({ children }: { children: ReactNode }) {
  return (
    <Collapsible className="group/details border-t border-border pt-1">
      <CollapsibleTrigger className="flex min-h-11 w-full items-center justify-between text-[13px] text-muted-foreground transition-colors hover:text-foreground">
        More details
        <ChevronDown className="size-4 transition-transform duration-200 group-data-[open]/details:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-200 ease-out data-[ending-style]:h-0 data-[starting-style]:h-0">
        <dl className="pb-2">{children}</dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

function NetworkFee({ txs }: { txs: number }) {
  return (
    <Row k="Network fees">
      about <Sol lamports={BASE_TX_FEE * BigInt(txs)} />{" "}
      <span className="text-muted-foreground">· {txs} tx</span>
    </Row>
  );
}

function KeyUse({ view }: { view: VaultView }) {
  return (
    <Row k="Protection key">
      1 of {view.signaturesLeft} uses left{" "}
      <span className="text-muted-foreground">
        · leaf {pad3(view.vault.nextLeaf)}
      </span>
    </Row>
  );
}

/** What the wallet is going to ask for, stated beforehand. */
export function Hint({ children }: { children: ReactNode }) {
  return (
    <p className="text-center text-[12px] text-muted-foreground">{children}</p>
  );
}
const PQ_HINT =
  "One approval in your wallet. Your 24 words sign here, in this tab.";

/** Entered amount → lamports, with the error message to display (null while the field is empty). */
function useAmount(
  max: bigint | null,
  min?: { lamports: bigint; text: string },
  overMax?: (max: bigint) => string,
) {
  const [text, setText] = useState("");
  const parsed = text.trim() ? parseSol(text) : null;
  let error: string | null = null;
  if (text.trim()) {
    if (parsed === null)
      error = "Enter an amount like 1.5, with up to 9 decimals.";
    else if (parsed === 0n) error = "Enter an amount above zero.";
    else if (min && parsed < min.lamports) error = min.text;
    else if (max !== null && parsed > max)
      error = overMax
        ? overMax(max)
        : `That is more than the ${formatSol(max)} SOL available.`;
  }
  return { text, setText, lamports: error ? null : parsed, error };
}

// ------------------------------------------------------------------ the card

export function ActionCard({
  kind,
  setKind,
  view,
  config,
  owner,
  unlocked,
  walletBal,
  flow,
  interrupted,
  stakeIndex,
  onPq,
  onDone,
  askSignal = 0,
  askOnMount = false,
}: {
  /**
   * Open the input on mount: the top button switches tabs (Deposit → Withdraw), which
   * recreates the card; the signal alone would then be ignored and a second click was needed.
   */
  askOnMount?: boolean;
  /** Changes on each click on "Enter 24 words" at the top of the screen: opens the input in the card. */
  askSignal?: number;
  kind: Kind;
  setKind: (k: Kind, stake?: number | null) => void;
  view: VaultView;
  config: Config | null;
  owner: Address;
  unlocked: boolean;
  walletBal: bigint | null;
  flow: Flow;
  interrupted: ActionInput | null;
  stakeIndex: number | null;
  onPq: (pq: boolean) => void;
  onDone: () => void;
}) {
  const v = view.vault;
  const [active, setActive] = useState<Active | null>(null);
  const [askPhrase, setAskPhrase] = useState(() => askOnMount && !unlocked);
  useEffect(() => {
    if (unlocked) setAskPhrase(false);
  }, [unlocked]);
  const seenAsk = useRef(askSignal);
  useEffect(() => {
    if (askSignal === seenAsk.current) return;
    seenAsk.current = askSignal;
    if (!unlocked) setAskPhrase(true);
  }, [askSignal, unlocked]);
  const tab = TABS.includes(kind);

  const start = async (a: Omit<Active, "leaf">) => {
    const next: Active = { ...a, leaf: a.pq ? v.nextLeaf : null };
    setActive(next);
    onPq(a.pq);
    const sigs = await flow.run(
      owner,
      a.prepare,
      a.pq ? "Signing with your protection key" : "Preparing the transaction",
    );
    if (sigs) {
      clearPending(v.address);
      onDone();
    }
  };
  const close = () => {
    flow.reset();
    setActive(null);
  };
  const discard = () => {
    clearPending(v.address);
    flow.reset();
    setActive(null);
    onDone();
  };
  const runInput = (input: ActionInput, k: Kind, done: string) =>
    start({
      kind: k,
      pq: true,
      titles: ["Write the post-quantum signature", "Execute in the vault"],
      prepare: () => plan.action(v.address, input),
      done,
    });

  const running = active && flow.state.phase !== "idle";
  const title = running
    ? LABEL[active.kind]
    : askPhrase
      ? "Enter your 24 words"
      : LABEL[kind];
  const back = running
    ? null
    : askPhrase
      ? () => setAskPhrase(false)
      : tab
        ? null
        : () => setKind("deposit");

  // ------------------------------------------------------------------ header: tabs, or back + title
  const head =
    !running && !askPhrase && tab ? (
      <div className="flex items-center justify-between border-b border-border pr-1.5 pl-2">
        <div role="tablist" aria-label="Actions" className="flex">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={kind === t}
              onClick={() => setKind(t)}
              disabled={flow.busy}
              className={cn(
                "relative min-h-12 px-3 text-[15px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                kind === t
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {LABEL[t]}
              {kind === t && (
                <span className="absolute inset-x-3 bottom-0 h-0.5 bg-acid" />
              )}
            </button>
          ))}
        </div>
        <MoreMenu
          onPick={(k) => setKind(k)}
          disabled={flow.busy}
          rescueOn={v.recovery !== null}
        />
      </div>
    ) : (
      <div className="flex min-h-12 items-center gap-1 border-b border-border px-1.5">
        {back && (
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Back"
            onClick={back}
          >
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <h2 className={cn("text-[15px]", !back && "pl-2.5")}>{title}</h2>
      </div>
    );

  let body: ReactNode;
  if (running) {
    body = (
      <FlowTrack
        state={flow.state}
        total={active.titles.length}
        labels={active.titles}
        leaf={active.leaf}
        pq={active.pq}
        onRetry={() => void start(active)}
        onDiscard={discard}
        onClose={close}
        doneText={active.done}
      />
    );
  } else if (askPhrase) {
    body = (
      <>
        <p className="text-[13px] text-muted-foreground">
          The 24 words you wrote down for this vault. They stay in this tab and
          are wiped when you lock, close it, or after 15 idle minutes.
        </p>
        <EnterPhrase
          compact
          autoFocus
          onDone={() => setAskPhrase(false)}
          onCancel={() => setAskPhrase(false)}
        />
      </>
    );
  } else {
    let blocked: ReactNode = null;
    if (NEEDS_PHRASE[kind] && unlocked) {
      if (view.verified === false)
        blocked = (
          <Alert variant="destructive">
            <AlertTitle>These 24 words do not open this vault</AlertTitle>
            <AlertDescription>
              Lock, then enter the words you wrote down for this vault.
            </AlertDescription>
          </Alert>
        );
      else if (
        view.signaturesLeft === 0 &&
        kind !== "rotate" &&
        kind !== "cancelrescue"
      )
        blocked = (
          <Alert variant="destructive">
            <AlertTitle>Your protection key is used up</AlertTitle>
            <AlertDescription>
              Renew it to keep using the vault. Same 24 words, nothing else
              changes.
              <Button
                size="sm"
                className="mt-3 w-fit"
                onClick={() => setKind("rotate")}
              >
                Renew key
              </Button>
            </AlertDescription>
          </Alert>
        );
    }
    body = (
      <>
        {interrupted && (
          <Alert variant="acid">
            <AlertTitle>An action did not finish</AlertTitle>
            <AlertDescription>
              {describe(interrupted)}. Sending it again costs nothing extra.
              <div className="mt-3 flex flex-wrap gap-2">
                {unlocked ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      void runInput(
                        interrupted,
                        interrupted.kind === "deactivate"
                          ? "unstake"
                          : interrupted.kind,
                        "Done. The interrupted action went through.",
                      )
                    }
                  >
                    Send it again
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setAskPhrase(true)}>
                    Enter 24 words
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={discard}>
                  Discard
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
        {blocked}
        <Gate.Provider
          value={{
            locked: NEEDS_PHRASE[kind] && !unlocked,
            onUnlock: () => setAskPhrase(true),
          }}
        >
          <div
            className={cn(
              "flex flex-col gap-4",
              blocked && "pointer-events-none opacity-45",
            )}
            aria-disabled={!!blocked || undefined}
            inert={!!blocked || undefined}
          >
            {kind === "deposit" && (
              <Deposit
                view={view}
                owner={owner}
                config={config}
                walletBal={walletBal}
                start={start}
              />
            )}
            {kind === "withdraw" && (
              <Withdraw
                view={view}
                owner={owner}
                config={config}
                run={runInput}
              />
            )}
            {kind === "stake" && (
              <Stake view={view} config={config} run={runInput} />
            )}
            {kind === "unstake" && (
              <Unstake view={view} preset={stakeIndex} run={runInput} />
            )}
            {kind === "collect" && (
              <Collect view={view} preset={stakeIndex} start={start} />
            )}
            {kind === "rotate" && <Rotate view={view} start={start} />}
            {kind === "close" && (
              <Close view={view} owner={owner} config={config} run={runInput} />
            )}
            {kind === "rescue" && (
              <RescueSetup
                view={view}
                start={start}
                onCancelRequest={() => setKind("cancelrescue")}
              />
            )}
            {kind === "cancelrescue" && (
              <CancelRescue view={view} owner={owner} start={start} />
            )}
          </div>
        </Gate.Provider>
      </>
    );
  }

  return (
    <section
      aria-label={title}
      className="border border-border bg-card/85 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.9)] backdrop-blur-md"
    >
      {head}
      <div className="flex flex-col gap-4 p-4 sm:p-5">{body}</div>
    </section>
  );
}

function MoreMenu({
  onPick,
  disabled,
  rescueOn,
}: {
  onPick: (k: Kind) => void;
  disabled?: boolean;
  rescueOn: boolean;
}) {
  const [open, setOpen] = useState(false);
  const item = (k: Kind, text: string) => (
    <button
      type="button"
      onClick={() => {
        setOpen(false);
        onPick(k);
      }}
      className={cn(
        "flex min-h-11 w-full flex-col justify-center px-3 py-2 text-left transition-colors hover:bg-foreground/[0.06]",
        k === "close" && "text-destructive",
      )}
    >
      <span className="text-sm">{LABEL[k]}</span>
      <span className="text-[12px] text-muted-foreground">{text}</span>
    </button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="More actions"
            disabled={disabled}
          />
        }
      >
        <Ellipsis className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-0 rounded-none p-1">
        {item(
          "rescue",
          rescueOn
            ? "On · replace or remove it"
            : "A backup that can take over after 7 days",
        )}
        {item("rotate", "Fresh signatures from the same 24 words")}
        {item("close", "Send everything out and close it")}
      </PopoverContent>
    </Popover>
  );
}

type Start = (a: Omit<Active, "leaf">) => Promise<void>;
type RunInput = (i: ActionInput, k: Kind, done: string) => Promise<void>;

// ------------------------------------------------------------------ Deposit (wallet only)
function Deposit({
  view,
  owner,
  config,
  walletBal,
  start,
}: {
  view: VaultView;
  owner: Address;
  config: Config | null;
  walletBal: bigint | null;
  start: Start;
}) {
  const v = view.vault;
  const fromWallet =
    walletBal === null
      ? null
      : walletBal > WALLET_RESERVE
        ? walletBal - WALLET_RESERVE
        : 0n;
  // Beta cap: the program rejects anything above it, so warn before signing.
  const room = config ? depositRoom(view, config) : null;
  const capped = room !== null && (fromWallet === null || room < fromWallet);
  const max = capped ? room : fromWallet;
  const a = useAmount(
    max,
    undefined,
    capped
      ? (m) =>
          m === 0n
            ? "This vault is at its beta limit. It accepts no more deposits for now."
            : `This vault can take ${formatSol(m)} SOL more during the beta.`
      : undefined,
  );
  if (v.status === "closed")
    return (
      <p className="text-sm text-muted-foreground">
        This vault is closed and refuses deposits. You can still withdraw what
        remains.
      </p>
    );
  return (
    <>
      <AmountBox
        id="dep-amount"
        label="You deposit"
        value={a.text}
        onChange={a.setText}
        error={a.error}
        max={max}
        maxLabel={capped ? "Up to" : "Wallet"}
      />
      <Line k="Fee">Free</Line>
      <Details>
        <Row k="From your wallet" mono>
          {owner}
        </Row>
        <Row k="To this vault" mono>
          {v.address}
        </Row>
        {config && room !== null && (
          <Row k="Beta limit per vault">
            <Sol lamports={config.depositCap} digits={2} />{" "}
            <span className="text-muted-foreground">
              · <Sol lamports={room} digits={4} unit={false} /> left
            </span>
          </Row>
        )}
        <NetworkFee txs={1} />
      </Details>
      <Submit
        disabled={!a.lamports}
        onClick={() =>
          a.lamports &&
          void start({
            kind: "deposit",
            pq: false,
            titles: ["Send SOL to the vault"],
            prepare: () => plan.deposit(owner, v.address, a.lamports!),
            done: `Deposited ${formatSol(a.lamports)} SOL.`,
          })
        }
      >
        {a.lamports ? `Deposit ${formatSol(a.lamports)} SOL` : "Deposit"}
      </Submit>
      <Hint>Only your wallet is needed to deposit.</Hint>
    </>
  );
}

// ------------------------------------------------------------------ Withdraw
function Destination({
  id,
  value,
  onChange,
  owner,
}: {
  id: string;
  value: string;
  onChange: (s: string) => void;
  owner: Address;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  // height = content (also where `field-sizing` is not supported); recomputed on each input and on resize
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + 2}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [value]);
  const err =
    value.trim() && !isAddress(value)
      ? "This is not a Solana address. Check it character by character."
      : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <label htmlFor={id} className="text-[13px] text-muted-foreground">
          Send to
        </label>
        {value.trim() !== owner && (
          <button
            type="button"
            onClick={() => onChange(owner)}
            className="-my-2 min-h-11 font-mono text-[12px] text-muted-foreground transition-colors hover:text-acid"
          >
            Use my wallet
          </button>
        )}
      </div>
      {/* the full address (44 characters) stays visible while typing */}
      <Textarea
        ref={area}
        id={id}
        rows={1}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\s+/g, ""))}
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        inputMode="text"
        enterKeyHint="done"
        placeholder="Solana address"
        aria-invalid={!!err || undefined}
        aria-describedby={err ? `${id}-err` : undefined}
        className="min-h-11 py-2.5 font-mono text-[13px] leading-[1.55] break-all [field-sizing:fixed] md:text-[13px]"
      />
      {err && (
        <p id={`${id}-err`} className="text-[13px] text-destructive">
          {err}
        </p>
      )}
    </div>
  );
}

/** Destination: "Your wallet" by default (one line), the full field only when it is changed. */
function SendTo({
  id,
  value,
  onChange,
  owner,
}: {
  id: string;
  value: string;
  onChange: (s: string) => void;
  owner: Address;
}) {
  const [edit, setEdit] = useState(false);
  if (!edit && value === owner)
    return (
      <div className="flex min-h-11 items-center justify-between gap-3 border border-border bg-background/70 px-4">
        <span className="text-[13px] text-muted-foreground">Send to</span>
        <span className="flex min-w-0 items-center gap-3">
          <span className="truncate text-[14px]">
            Your wallet{" "}
            <span className="font-mono text-[12px] text-muted-foreground">
              {shortAddress(owner)}
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              setEdit(true);
              onChange("");
            }}
            className="-my-2 min-h-11 shrink-0 font-mono text-[12px] text-muted-foreground transition-colors hover:text-acid"
          >
            Change
          </button>
        </span>
      </div>
    );
  return (
    <Destination id={id} value={value} onChange={onChange} owner={owner} />
  );
}

function Withdraw({
  view,
  owner,
  config,
  run,
}: {
  view: VaultView;
  owner: Address;
  config: Config | null;
  run: RunInput;
}) {
  const v = view.vault;
  const max = withdrawable(v);
  const a = useAmount(max);
  const [dest, setDest] = useState<string>(owner);
  const bps = config?.withdrawFeeBps ?? null;
  const fee =
    a.lamports !== null && bps !== null ? feeOf(a.lamports, bps) : null;
  const okDest = isAddress(dest);
  return (
    <>
      <AmountBox
        id="wd-amount"
        label="You withdraw"
        value={a.text}
        onChange={a.setText}
        error={a.error}
        max={max}
        maxLabel="Available"
      />
      <SendTo id="wd-dest" value={dest} onChange={setDest} owner={owner} />
      <div className="flex flex-col">
        <Line k="You receive" strong>
          {a.lamports && fee !== null ? (
            <Sol lamports={a.lamports - fee} />
          ) : (
            "–"
          )}
        </Line>
        <Line k={`Fee${bps !== null ? ` · ${formatBps(bps)}` : ""}`}>
          {fee !== null ? (
            <Sol lamports={fee} />
          ) : bps === null ? (
            <Skeleton className="ml-auto h-4 w-24" />
          ) : (
            "–"
          )}
        </Line>
      </div>
      <Details>
        <Row k="Destination" mono>
          {okDest ? dest.trim() : "–"}
        </Row>
        <Row k="Leaves the vault">
          {a.lamports ? <Sol lamports={a.lamports} /> : "–"}
        </Row>
        <KeyUse view={view} />
        <NetworkFee txs={2} />
      </Details>
      <Submit
        disabled={!a.lamports || !okDest || fee === null}
        onClick={() =>
          a.lamports &&
          void run(
            {
              kind: "withdraw",
              amount: a.lamports,
              destination: address(dest.trim()),
            },
            "withdraw",
            `Sent ${formatSol(a.lamports - (fee ?? 0n))} SOL to ${shortAddress(dest.trim())}.`,
          )
        }
      >
        {a.lamports ? `Withdraw ${formatSol(a.lamports)} SOL` : "Withdraw"}
      </Submit>
      <Hint>{PQ_HINT}</Hint>
    </>
  );
}

// ------------------------------------------------------------------ Stake
function ValidatorRow({
  x,
  selected,
  onClick,
}: {
  x: Validator;
  selected?: boolean;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <span className="min-w-0">
        <span className="block truncate font-mono text-[13px]">
          {shortAddress(x.vote, 6)}
        </span>
        <span className="block text-[12px] text-muted-foreground">
          {formatSol(x.activatedStake, 0)} SOL staked
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-[13px] tabular-nums">
          {x.commission}% fee
        </span>
        <span
          className={cn(
            "block text-[12px]",
            x.advised ? "text-acid" : "text-muted-foreground",
          )}
        >
          {x.advised ? "Recommended" : "High fee"}
        </span>
      </span>
    </>
  );
  if (!onClick)
    return (
      <div className="flex min-h-14 items-center justify-between gap-3">
        {inner}
      </div>
    );
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "flex min-h-14 w-full items-center justify-between gap-3 border px-3 text-left transition-colors",
        selected
          ? "border-acid bg-acid/6"
          : "border-border hover:border-foreground/40",
      )}
    >
      {inner}
    </button>
  );
}

function Stake({
  view,
  config,
  run,
}: {
  view: VaultView;
  config: Config | null;
  run: RunInput;
}) {
  const v = view.vault;
  const used = view.stakes.length;
  const max = withdrawable(v);
  const a = useAmount(max, {
    lamports: MIN_DELEGATION_LAMPORTS,
    text: "Staking needs at least 1 SOL.",
  });
  const [list, setList] = useState<Validator[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [vote, setVote] = useState<Address | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    loadValidators().then(
      (l) => {
        setList(l);
        setVote(
          (cur) => cur ?? l.find((x) => x.advised)?.vote ?? l[0]?.vote ?? null,
        );
      },
      () =>
        setErr("The validator list cannot be loaded. Check your connection."),
    );
  }, []);
  if (v.status === "closed")
    return (
      <p className="text-sm text-muted-foreground">
        This vault is closed and cannot stake.
      </p>
    );
  if (used >= MAX_STAKE_ACCOUNTS)
    return (
      <Alert>
        <AlertTitle>You already have 8 stakes</AlertTitle>
        <AlertDescription>
          That is the most a vault can hold. Unstake one, then collect it when
          it is ready, to stake again.
        </AlertDescription>
      </Alert>
    );
  const val = list?.find((x) => x.vote === vote) ?? null;
  return (
    <>
      <AmountBox
        id="st-amount"
        label="You stake"
        value={a.text}
        onChange={a.setText}
        error={a.error}
        max={max}
        maxLabel="Available"
      />
      <div className="flex flex-col gap-1.5">
        <div className="flex min-h-6 items-center justify-between">
          <span className="text-[13px] text-muted-foreground">Validator</span>
          {list && list.length > 1 && (
            <button
              type="button"
              onClick={() => setPicking((p) => !p)}
              className="-my-2 min-h-11 font-mono text-[12px] text-muted-foreground transition-colors hover:text-acid"
            >
              {picking ? "Done" : "Change"}
            </button>
          )}
        </div>
        {err && <p className="text-[13px] text-destructive">{err}</p>}
        {!list && !err && <Skeleton className="h-14 w-full" />}
        {list &&
          (picking ? (
            <div className="flex flex-col gap-2">
              {list.slice(0, 6).map((x) => (
                <ValidatorRow
                  key={x.vote}
                  x={x}
                  selected={x.vote === vote}
                  onClick={() => {
                    setVote(x.vote);
                    setPicking(false);
                  }}
                />
              ))}
            </div>
          ) : (
            val && (
              <div className="border border-border bg-background/70 px-3">
                <ValidatorRow x={val} />
              </div>
            )
          ))}
      </div>
      <Line k="Fees on rewards">
        {val && config ? (
          `${formatBps(config.commissionBps)} + ${val.commission}% validator`
        ) : (
          <Skeleton className="ml-auto h-4 w-32" />
        )}
      </Line>
      <Details>
        <Row k="Validator" mono>
          {val ? val.vote : "–"}
        </Row>
        <Row k="SafeVaultQ commission">
          {config
            ? `${formatBps(config.commissionBps)} of rewards, taken at collect`
            : "–"}
        </Row>
        <Row k="Stake">
          {used + 1} of {MAX_STAKE_ACCOUNTS}
        </Row>
        <Row k="Starts earning">At the next epoch</Row>
        <Row k="Stake account rent">
          Paid by your wallet, returns to the vault at collect
        </Row>
        <KeyUse view={view} />
        <NetworkFee txs={2} />
      </Details>
      <Submit
        disabled={!a.lamports || !vote || !config}
        onClick={() =>
          a.lamports &&
          vote &&
          void run(
            { kind: "stake", amount: a.lamports, vote },
            "stake",
            `Staked ${formatSol(a.lamports)} SOL. It starts earning at the next epoch.`,
          )
        }
      >
        {a.lamports ? `Stake ${formatSol(a.lamports)} SOL` : "Stake"}
      </Submit>
      <Hint>Staked SOL stays behind both keys. {PQ_HINT.split(". ")[0]}.</Hint>
    </>
  );
}

// ------------------------------------------------------------------ Unstake / Collect (opened from a stake)
export const STAKE_STATUS: Record<string, string> = {
  activating: "Starting",
  active: "Earning",
  deactivating: "Stopping",
  inactive: "Ready to collect",
  missing: "Missing",
};

function StakeChoice({
  view,
  value,
  onChange,
  allow,
}: {
  view: VaultView;
  value: number | null;
  onChange: (i: number) => void;
  allow: (phase: string) => boolean;
}) {
  const ok = view.stakes.filter((s) => allow(s.phase));
  if (ok.length < 2) return null;
  return (
    <div className="flex flex-col gap-2" role="radiogroup" aria-label="Stake">
      {ok.map((s) => (
        <button
          key={s.index}
          type="button"
          role="radio"
          aria-checked={value === s.index}
          onClick={() => onChange(s.index)}
          className={cn(
            "flex min-h-12 items-center justify-between gap-3 border px-3 text-left transition-colors",
            value === s.index
              ? "border-acid bg-acid/6"
              : "border-border hover:border-foreground/40",
          )}
        >
          <span className="truncate font-mono text-[12px] text-muted-foreground">
            {s.voter ? shortAddress(s.voter, 5) : "no validator"}
          </span>
          <Sol lamports={s.lamports} digits={4} className="text-[13px]" />
        </button>
      ))}
    </div>
  );
}

function Unstake({
  view,
  preset,
  run,
}: {
  view: VaultView;
  preset: number | null;
  run: RunInput;
}) {
  const can = (p: string) => p === "active" || p === "activating";
  const first = view.stakes.find((s) => can(s.phase))?.index ?? null;
  const [idx, setIdx] = useState<number | null>(preset ?? first);
  useEffect(() => setIdx(preset ?? first), [preset, first]);
  const s = view.stakes.find((x) => x.index === idx && can(x.phase));
  if (!view.stakes.some((x) => can(x.phase)))
    return (
      <p className="text-sm text-muted-foreground">
        No stake is earning right now.
      </p>
    );
  return (
    <>
      <StakeChoice view={view} value={idx} onChange={setIdx} allow={can} />
      <div className="flex flex-col">
        <Line k="Stops earning" strong>
          {s ? <Sol lamports={s.lamports} /> : "–"}
        </Line>
        <Line k="Then">Collect it when the epoch ends</Line>
      </div>
      <Details>
        <Row k="Validator" mono>
          {s?.voter ?? "–"}
        </Row>
        <KeyUse view={view} />
        <NetworkFee txs={2} />
      </Details>
      <Submit
        disabled={!s}
        onClick={() =>
          s &&
          void run(
            { kind: "deactivate", index: s.index },
            "unstake",
            "Your stake is stopping. Collect it when the epoch ends.",
          )
        }
      >
        Unstake
      </Submit>
      <Hint>{PQ_HINT}</Hint>
    </>
  );
}

function Collect({
  view,
  preset,
  start,
}: {
  view: VaultView;
  preset: number | null;
  start: Start;
}) {
  const can = (p: string) => p === "inactive";
  const first = view.stakes.find((s) => can(s.phase))?.index ?? null;
  const [idx, setIdx] = useState<number | null>(preset ?? first);
  useEffect(() => setIdx(preset ?? first), [preset, first]);
  const s = view.stakes.find((x) => x.index === idx && can(x.phase));
  const calc = useMemo(() => {
    if (!s) return null;
    const rewards = s.lamports > s.principal ? s.lamports - s.principal : 0n;
    const fee = feeOf(rewards, s.commissionBps);
    return { rewards, fee, net: s.lamports - fee };
  }, [s]);
  if (!view.stakes.some((x) => can(x.phase)))
    return (
      <p className="text-sm text-muted-foreground">
        Nothing to collect yet. A stake is ready one epoch after you unstake it.
      </p>
    );
  return (
    <>
      <StakeChoice view={view} value={idx} onChange={setIdx} allow={can} />
      <div className="flex flex-col">
        <Line k="Back in your vault" strong>
          {calc ? <Sol lamports={calc.net} /> : "–"}
        </Line>
        <Line k="Rewards earned">
          {calc ? <Sol lamports={calc.rewards} /> : "–"}
        </Line>
      </div>
      <Details>
        <Row k="Stake balance">{s ? <Sol lamports={s.lamports} /> : "–"}</Row>
        <Row k="Principal">{s ? <Sol lamports={s.principal} /> : "–"}</Row>
        <Row
          k={`Commission${s ? ` · ${formatBps(s.commissionBps)} of rewards` : ""}`}
        >
          {calc ? <Sol lamports={calc.fee} /> : "–"}
        </Row>
        <NetworkFee txs={1} />
      </Details>
      <Submit
        disabled={!s}
        onClick={() =>
          s &&
          void start({
            kind: "collect",
            pq: false,
            titles: ["Return the stake to the vault"],
            prepare: () => plan.reclaim(view.vault.address, s.index),
            done: "Collected into your vault.",
          })
        }
      >
        {calc ? `Collect ${formatSol(calc.net, 4)} SOL` : "Collect"}
      </Submit>
      <Hint>
        No recovery phrase needed: the SOL can only go back to your vault.
      </Hint>
    </>
  );
}

// ------------------------------------------------------------------ Renew key (rotation, 3 tx)
function Rotate({ view, start }: { view: VaultView; start: Start }) {
  const v = view.vault;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Your protection key can sign {ORDINARY} times. Renewing it gives you a
        fresh one from the same 24 words. Your balance and stakes stay as they
        are.
      </p>
      <Line k="Uses left on this key" strong>
        {view.signaturesLeft}
      </Line>
      <Details>
        <Row k="Current key">
          #{v.keyIndex} · {v.nextLeaf} of 256 leaves used
        </Row>
        <Row k="New key">
          #{v.keyIndex + 1} · {ORDINARY} signatures
        </Row>
        <Row k="Signed by">old key and new key</Row>
        <NetworkFee txs={3} />
      </Details>
      <Submit
        onClick={() =>
          void start({
            kind: "rotate",
            pq: true,
            titles: [
              "Write the old key signature",
              "Write the new key proof",
              "Switch to the new key",
            ],
            prepare: () => plan.rotate(v.address),
            done: `Your new key is active, with ${ORDINARY} uses.`,
          })
        }
      >
        Renew key
      </Submit>
      <Hint>{PQ_HINT}</Hint>
    </>
  );
}

// ------------------------------------------------------------------ Close vault
function Close({
  view,
  owner,
  config,
  run,
}: {
  view: VaultView;
  owner: Address;
  config: Config | null;
  run: RunInput;
}) {
  const v = view.vault;
  const [dest, setDest] = useState<string>(owner);
  const [sure, setSure] = useState(false);
  const amt = withdrawable(v);
  const bps = config?.withdrawFeeBps ?? null;
  const fee = bps !== null ? feeOf(amt, bps) : null;
  if (v.status === "closed")
    return (
      <p className="text-sm text-muted-foreground">
        This vault is already closed.
      </p>
    );
  if (view.stakes.length)
    return (
      <Alert>
        <AlertTitle>Collect your stakes first</AlertTitle>
        <AlertDescription>
          This vault still has {view.stakes.length} stake
          {view.stakes.length > 1 ? "s" : ""}. Unstake and collect each one
          before closing it.
        </AlertDescription>
      </Alert>
    );
  return (
    <>
      <SendTo id="cl-dest" value={dest} onChange={setDest} owner={owner} />
      <div className="flex flex-col">
        <Line k="You receive" strong>
          {fee !== null ? <Sol lamports={amt - fee} /> : "–"}
        </Line>
        <Line k={`Fee${bps !== null ? ` · ${formatBps(bps)}` : ""}`}>
          {fee !== null ? (
            <Sol lamports={fee} />
          ) : (
            <Skeleton className="ml-auto h-4 w-24" />
          )}
        </Line>
      </div>
      <Details>
        <Row k="Destination" mono>
          {isAddress(dest) ? dest.trim() : "–"}
        </Row>
        <Row k="Leaves the vault">
          <Sol lamports={amt} />
        </Row>
        <Row k="Stays in the closed vault">
          <Sol lamports={VAULT_RENT_LAMPORTS} />
        </Row>
        <NetworkFee txs={2} />
      </Details>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
        <Checkbox
          checked={sure}
          onCheckedChange={(c) => setSure(c === true)}
          className="mt-0.5"
        />
        <span>
          I understand a closed vault cannot take deposits or stake again.
        </span>
      </label>
      <Submit
        variant="destructive"
        disabled={!sure || !isAddress(dest) || fee === null}
        onClick={() =>
          void run(
            { kind: "close", destination: address(dest.trim()) },
            "close",
            "The vault is closed. Its funds are on their way.",
          )
        }
      >
        Close vault
      </Submit>
      <Hint>{PQ_HINT}</Hint>
    </>
  );
}

/** Keeps the last non-null value (for display during a refresh). */
export function useLatest<T>(v: T | null): T | null {
  const r = useRef<T | null>(v);
  if (v !== null) r.current = v;
  return r.current;
}

// ------------------------------------------------------------------ Recovery phrase
export const RESCUE_COPY: PhraseCopy = {
  title: "Write your rescue phrase on paper",
  intro:
    "These 24 words can move this vault to a new wallet if you lose your wallet or your main 24 words. It only happens after 7 days, and your main 24 words can stop it.",
  bullets: [
    "Paper is safest. A downloaded file belongs offline, on a USB drive: not in a cloud folder, not next to your wallet.",
    "Keep it away from your main 24 words, or give it to someone you trust.",
    "Write this vault's address next to it: the rescue needs both.",
  ],
  quizIntro: "A quick check that the rescue phrase is written down.",
  file: { name: "safevaultq-rescue-phrase.txt", label: "SafeVaultQ: rescue phrase (write the vault address next to it)" },
};

/** Date and countdown of a deadline (cluster Unix seconds). */
export function Countdown({ at, now }: { at: bigint; now: bigint }) {
  const left = Number(at - now);
  const date = new Date(Number(at) * 1000).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  if (left <= 0) return <>since {date}</>;
  const d = Math.floor(left / 86_400);
  const h = Math.floor((left % 86_400) / 3_600);
  const m = Math.max(1, Math.floor((left % 3_600) / 60));
  return (
    <>
      {date} · in{" "}
      {d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min`}
    </>
  );
}
/** Local clock in seconds, resynced to the cluster clock when the view loads. */
function useUnixNow(): bigint {
  const now = useNow(30_000);
  return BigInt(Math.floor(now / 1000));
}

function RescueSetup({
  view,
  start,
  onCancelRequest,
}: {
  view: VaultView;
  start: Start;
  onCancelRequest: () => void;
}) {
  const v = view.vault;
  const [stage, setStage] = useState<"info" | "words" | "confirm" | "remove">(
    "info",
  );
  const [phrase, setPhrase] = useState<string | null>(null);
  const on = v.recovery !== null;

  if (v.pending)
    return (
      <Alert variant="destructive">
        <AlertTitle>A rescue request is pending</AlertTitle>
        <AlertDescription>
          Cancel it before you change the rescue phrase.
          <Button size="sm" className="mt-3 w-fit" onClick={onCancelRequest}>
            See the request
          </Button>
        </AlertDescription>
      </Alert>
    );

  if (stage === "words")
    return (
      <CreatePhrase
        steps={false}
        copy={RESCUE_COPY}
        onBack={() => setStage("info")}
        onReady={(p) => {
          setPhrase(p);
          setStage("confirm");
        }}
      />
    );

  if (stage === "confirm" && phrase)
    return (
      <>
        <p className="text-sm text-muted-foreground">
          Last step: write this vault&apos;s address next to your rescue phrase.
          Whoever rescues the vault needs both.
        </p>
        <div className="flex items-start gap-2 border border-border p-3">
          <span className="min-w-0 flex-1 font-mono text-[12px] break-all">
            {v.address}
          </span>
          <CopyButton value={v.address} label="Copy vault address" />
        </div>
        <Details>
          <Row k="Signed by">your wallet, your 24 words, the rescue key</Row>
          <Row k="Delay before a rescue">7 days, fixed</Row>
          {on && <Row k="Replaces">rescue key #{v.recovery!.keyIndex}</Row>}
          <NetworkFee txs={3} />
        </Details>
        <Submit
          onClick={() =>
            void start({
              kind: "rescue",
              pq: true,
              titles: [
                "Write your 24 words signature",
                "Write the rescue key proof",
                on ? "Replace the rescue phrase" : "Turn on the rescue phrase",
              ],
              prepare: () => plan.setRescue(v.address, phrase),
              done: "Your rescue phrase is on. Keep it with this vault's address.",
            })
          }
        >
          {on ? "Replace rescue phrase" : "Turn on rescue phrase"}
        </Submit>
        <Hint>{PQ_HINT}</Hint>
      </>
    );

  if (stage === "remove")
    return (
      <>
        <p className="text-sm text-muted-foreground">
          After this, nobody can rescue the vault. Losing your wallet or your 24
          words would lock it for good.
        </p>
        <Details>
          <Row k="Signed by">your wallet and your 24 words</Row>
          <NetworkFee txs={2} />
        </Details>
        <Submit
          onClick={() =>
            void start({
              kind: "rescue",
              pq: true,
              titles: [
                "Write your 24 words signature",
                "Remove the rescue phrase",
              ],
              prepare: () => plan.setRescue(v.address, null),
              done: "The rescue phrase is removed. It no longer works.",
            })
          }
        >
          Remove rescue phrase
        </Submit>
        <Button
          variant="ghost"
          className="w-fit"
          onClick={() => setStage("info")}
        >
          Keep it
        </Button>
      </>
    );

  return (
    <>
      <p className="text-sm text-muted-foreground">
        A rescue phrase is a second set of 24 words. If you lose your wallet or
        your main 24 words, it can move this vault to a new wallet and new
        words.
      </p>
      <ul className="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
        <li className="border-l border-acid/60 pl-3">
          A rescue only happens 7 days after it starts.
        </li>
        <li className="border-l border-acid/60 pl-3">
          During those 7 days, your main 24 words can cancel it. Cancelling also
          turns the rescue phrase off, so you can set up a new one.
        </li>
        <li className="border-l border-destructive/70 pl-3">
          Nobody warns you when a rescue starts: this app shows it, so open it
          at least once a week if you turn this on.
        </li>
      </ul>
      <Line k="Rescue phrase" strong>
        {on ? "On" : "Off"}
      </Line>
      {on ? (
        <div className="flex flex-wrap gap-2">
          <Submit onClick={() => setStage("words")}>
            Replace with new words
          </Submit>
          <Button
            variant="outline"
            size="lg"
            className="text-destructive"
            onClick={() => setStage("remove")}
          >
            Remove
          </Button>
        </div>
      ) : (
        <Submit onClick={() => setStage("words")}>
          Create a rescue phrase
        </Submit>
      )}
    </>
  );
}

function CancelRescue({
  view,
  owner,
  start,
}: {
  view: VaultView;
  owner: Address;
  start: Start;
}) {
  const v = view.vault;
  const now = useUnixNow();
  if (!v.pending)
    return (
      <p className="text-sm text-muted-foreground">
        No rescue request is pending on this vault.
      </p>
    );
  return (
    <>
      <Alert variant="destructive">
        <AlertTitle>Someone used the rescue phrase</AlertTitle>
        <AlertDescription>
          If it was not you, cancel now. Otherwise the wallet below takes the
          vault when the countdown ends.
        </AlertDescription>
      </Alert>
      <Details>
        <Row k="New wallet" mono>
          {v.pending.authority}
        </Row>
        <Row k="Takes over">
          <Countdown at={v.pending.unlockAt} now={now} />
        </Row>
        <Row k="Signed by">your 24 words only</Row>
        <NetworkFee txs={2} />
      </Details>
      <Submit
        onClick={() =>
          void start({
            kind: "cancelrescue",
            pq: true,
            titles: ["Write your 24 words signature", "Cancel the request"],
            prepare: () => plan.cancelRescue(v.address, owner),
            done: "Cancelled. The rescue phrase is now off. If you did not start this request, someone has that phrase: set up a new one in Settings.",
          })
        }
      >
        Cancel the request
      </Submit>
      <Hint>
        Cancelling needs only your 24 words, not this wallet&apos;s approval of
        the vault: it still works if your wallet key leaked. It also turns the
        rescue phrase off.
      </Hint>
    </>
  );
}
