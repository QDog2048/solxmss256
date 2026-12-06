/**
 * d5 "Matter" app: a single island. Layout: the balance, then
 * a centered action card (Deposit, Withdraw, Stake; the rest in "⋯" or on a stake), then the stakes.
 * A dot field stays in the background.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Address } from "@solana/kit";
import {
  connect,
  disconnect,
  formatSol,
  interruptedAction,
  lock,
  MAX_STAKE_ACCOUNTS,
  plan,
  registerDevWallet,
  shortAddress,
  startWalletDiscovery,
  useConfig,
  UNLIMITED_DEPOSIT_CAP,
  useFlow,
  useLockDeadline,
  useUnlocked,
  useVaults,
  useWallet,
  VAULT_RENT_LAMPORTS,
  walletBalance,
  withdrawable,
  annualRate,
  earningEpochs,
  explorerAccount,
  feeOf,
  formatBps,
  SLOT_SECONDS,
  stakeContext,
  type StakeContext,
  type ActionInput,
  type FlowState,
  unlock,
  type VaultView,
} from "@/core";
import type { Step } from "@qv/sdk";
import { Button } from "../ui/button.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { cn } from "cn";
import { MARK } from "../logo.ts";
import { ChevronDown } from "lucide-react";
import { ActionCard, STAKE_STATUS, useLatest, type Kind } from "./Actions.tsx";
import { CreatePhrase, EnterPhrase } from "./Phrase.tsx";
import { PendingRescueBanner, RescueRequests, RescueStart } from "./Rescue.tsx";
import { FlowTrack } from "./FlowTrack.tsx";
import { Preview } from "./Preview.tsx";
import { DotField } from "./DotField.tsx";
import { ActivityPanel, LiveBar } from "./Activity.tsx";
import {
  BigSol,
  CopyButton,
  ORDINARY,
  pad3,
  Row,
  Sol,
  Steps,
  Tag,
  useNow,
} from "./parts.tsx";
import { IS_DEVNET, TestSol, TestSolButton } from "./TestSol.tsx";
import { parseSol } from "@/core";
import { Input } from "../ui/input.tsx";

const CLUSTER_NAME =
  (import.meta.env.PUBLIC_QV_CLUSTER as string | undefined) ?? "localnet";
const LOW_SIGNATURES = 20;
/** Tabs where the card can open the 24-word input. */
const NEEDS_WORDS = new Set<Kind>([
  "withdraw",
  "stake",
  "unstake",
  "rotate",
  "close",
]);

function Logo({ className }: { className?: string }) {
  return (
    <a
      href="/"
      className={cn(
        "flex min-h-11 items-center gap-2.5 text-foreground",
        className,
      )}
      aria-label="SafeVaultQ home"
    >
      <span className="size-6" dangerouslySetInnerHTML={{ __html: MARK() }} />
      <span className="text-[15px] font-medium [font-stretch:112%]">
        SafeVaultQ
      </span>
    </a>
  );
}

// ------------------------------------------------------------------ top bar
function LockStatus() {
  const unlocked = useUnlocked();
  const deadline = useLockDeadline();
  const now = useNow(1000);
  if (!unlocked || !deadline) return null;
  const s = Math.max(0, Math.round((deadline - now) / 1000));
  const mm = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, "0");
  return (
    <div className="flex items-center gap-1">
      <span
        className="hidden font-mono text-[11px] text-muted-foreground tabular-nums sm:inline"
        title="The phrase is wiped after 15 minutes without activity"
      >
        locks in {mm}:{ss}
      </span>
      <Button variant="ghost" size="sm" className="h-11 px-3" onClick={lock}>
        Lock
      </Button>
    </div>
  );
}

function WalletButton({ bal }: { bal: bigint | null }) {
  const w = useWallet();
  if (!w.owner) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="outline" className="h-11 gap-2.5 px-3">
            {w.wallet?.icon && (
              <img src={w.wallet.icon} alt="" className="size-5" />
            )}
            <span className="font-mono text-[13px]">
              {shortAddress(w.owner)}
            </span>
            {bal !== null && (
              <span className="hidden font-mono text-[12px] text-muted-foreground tabular-nums md:inline">
                {formatSol(bal, 4)} SOL
              </span>
            )}
          </Button>
        }
      />
      <PopoverContent align="end" className="w-80 gap-3 rounded-sm p-4 text-sm">
        <Tag>[ {w.wallet?.name} ]</Tag>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[12px] break-all">{w.owner}</span>
          <CopyButton value={w.owner} label="Copy wallet address" />
        </div>
        {bal !== null && (
          <p className="text-muted-foreground">
            Balance <Sol lamports={bal} className="text-foreground" />
          </p>
        )}
        <Button variant="outline" onClick={() => void disconnect()}>
          Disconnect
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** Below this balance, the "Test SOL" button is highlighted (creating a vault costs a little over 0.1 SOL). */
const LOW_BALANCE = 200_000_000n;

function TopBar({ bal }: { bal: bigint | null }) {
  const w = useWallet();
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md lg:px-5">
      <div className="flex items-center gap-4">
        <Logo />
        <Tag className="hidden sm:inline">[ {CLUSTER_NAME} ]</Tag>
      </div>
      <div className="flex items-center gap-2">
        <LockStatus />
        {IS_DEVNET && w.owner && (
          <TestSolButton
            owner={w.owner}
            low={bal !== null && bal < LOW_BALANCE}
          />
        )}
        <WalletButton bal={bal} />
      </div>
    </header>
  );
}

// ------------------------------------------------------------------ connection and vault creation
function Onboard({
  owner,
  hasVaults,
  createFee,
  depositCap,
  bal,
  flow,
  onPq,
  onFinish,
  onCancel,
  onRescue,
  initial = "choose",
}: {
  onRescue: () => void;
  /** Entry step: "phrase" from the preview's "Create your vault", "restore" from "I already have my 24 words". */
  initial?: "choose" | "phrase" | "restore";
  owner: Address;
  hasVaults: boolean;
  createFee: bigint | null;
  /** Deposit cap per vault; null = unlimited or not read yet. */
  depositCap: bigint | null;
  bal: bigint | null;
  flow: ReturnType<typeof useFlow>;
  onPq: (pq: boolean) => void;
  onFinish: (vault: Address | null) => void;
  onCancel: (() => void) | null;
}) {
  const unlocked = useUnlocked();
  const [stage, setStage] = useState<
    "choose" | "phrase" | "restore" | "fee" | "deposit"
  >(initial);
  const [restored, setRestored] = useState(false);
  // from the preview, "back" returns to the preview rather than to a choice screen never seen
  const toStart = () =>
    initial !== "choose" && onCancel ? onCancel() : setStage("choose");
  const [phrase, setPhrase] = useState<string | null>(null);
  const [vault, setVault] = useState<Address | null>(null);
  const [labels, setLabels] = useState<string[]>([
    "Write the key proof",
    "Create the vault",
  ]);
  const [depText, setDepText] = useState("");
  const [running, setRunning] = useState<"create" | "deposit" | null>(null);
  const prepRef = useRef<() => Promise<Step[]>>(async () => []);

  const total =
    createFee !== null ? createFee + VAULT_RENT_LAMPORTS + 10_000n : null;
  const short = bal !== null && total !== null && bal < total;

  const doCreate = async () => {
    // the phrase only enters the session at creation time
    if (phrase && !unlocked) unlock(phrase);
    setRunning("create");
    onPq(true);
    prepRef.current = async () => {
      const r = await plan.create(owner);
      setVault(r.vault);
      setLabels(
        r.steps.map((s) =>
          s.label === "execute" ? "Create the vault" : "Write the key proof",
        ),
      );
      return r.steps;
    };
    const ok = await flow.run(
      owner,
      prepRef.current,
      "Proving you hold the new key",
    );
    if (ok) setPhrase(null);
  };
  const depLamports = depText.trim() ? parseSol(depText) : null;
  const depErr =
    depText.trim() && (depLamports === null || depLamports === 0n)
      ? "Enter an amount above zero, like 1.5."
      : depLamports !== null && depositCap !== null && depLamports > depositCap
        ? `A vault takes up to ${formatSol(depositCap)} SOL during the beta.`
        : depLamports !== null && bal !== null && depLamports > bal
          ? "Your wallet does not hold that much."
          : null;
  const doDeposit = async () => {
    if (!vault || !depLamports) return;
    setRunning("deposit");
    onPq(false);
    prepRef.current = () => plan.deposit(owner, vault, depLamports);
    const ok = await flow.run(owner, prepRef.current, "Preparing the deposit");
    if (ok) {
      flow.reset();
      onFinish(vault);
    }
  };

  if (running && flow.state.phase !== "idle") {
    const isCreate = running === "create";
    return (
      <Wrap
        step={isCreate ? 3 : undefined}
        title={isCreate ? "Creating your vault" : "Adding your SOL"}
      >
        <FlowTrack
          state={flow.state}
          total={isCreate ? labels.length : 1}
          labels={isCreate ? labels : ["Send SOL to the vault"]}
          leaf={isCreate ? 0 : null}
          pq={isCreate}
          onRetry={() => void flow.run(owner, prepRef.current)}
          onDiscard={() => {
            flow.reset();
            setRunning(null);
          }}
          onClose={() => {
            flow.reset();
            setRunning(null);
            if (isCreate) setStage("deposit");
            else onFinish(vault);
          }}
          doneText={
            isCreate
              ? "Your vault is ready. Add your first SOL next."
              : "Deposited."
          }
        />
      </Wrap>
    );
  }

  if (stage === "phrase")
    return (
      <Wrap>
        <CreatePhrase
          onReady={(p) => {
            setPhrase(p);
            setStage("fee");
          }}
          onBack={toStart}
        />
      </Wrap>
    );
  if (stage === "restore")
    return (
      <Wrap>
        <EnterPhrase
          onDone={() => {
            if (hasVaults) return onFinish(null);
            setRestored(true);
            setStage("choose");
          }}
          onCancel={toStart}
        />
      </Wrap>
    );
  if (stage === "fee")
    return (
      <Wrap step={3} title="Create your vault">
        <p className="text-muted-foreground">
          One approval in your wallet and your vault is ready.
        </p>
        <dl className="border border-border bg-background/60 px-4 py-1">
          <Row k="Total from your wallet" strong>
            {total !== null ? <Sol lamports={total} /> : "–"}
          </Row>
          <Row k="Creation fee">
            {createFee !== null ? (
              <Sol lamports={createFee} />
            ) : (
              <Skeleton className="ml-auto h-4 w-24" />
            )}
          </Row>
          <Row k="Account rent, refundable">
            <Sol lamports={VAULT_RENT_LAMPORTS} />
          </Row>
          <Row k="Network fees">
            about <Sol lamports={10_000n} />
          </Row>
        </dl>
        {short &&
          (IS_DEVNET ? (
            <TestSol owner={owner} />
          ) : (
            <Alert variant="destructive">
              <AlertTitle>Not enough SOL in this wallet</AlertTitle>
              <AlertDescription>
                It holds {formatSol(bal ?? 0n)} SOL. Add some, then come back.
              </AlertDescription>
            </Alert>
          ))}
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            disabled={createFee === null || short}
            onClick={() => void doCreate()}
          >
            Create vault
          </Button>
          <Button size="lg" variant="ghost" onClick={() => setStage("choose")}>
            Back
          </Button>
        </div>
      </Wrap>
    );
  if (stage === "deposit")
    return (
      <Wrap title="Add your first SOL">
        <p className="text-muted-foreground">
          From your wallet into the vault. Taking it out later needs both keys.
        </p>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <label
              htmlFor="first-dep"
              className="text-[13px] text-muted-foreground"
            >
              Amount
            </label>
            {bal !== null && (
              <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
                Wallet {formatSol(bal, 4)} SOL
              </span>
            )}
          </div>
          <div className="relative">
            <Input
              id="first-dep"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={depText}
              onChange={(e) => setDepText(e.target.value)}
              aria-invalid={!!depErr || undefined}
              className="h-12 pr-14 font-mono text-lg md:text-lg"
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-xs text-muted-foreground">
              SOL
            </span>
          </div>
          {depErr ? (
            <p className="text-[13px] text-destructive">{depErr}</p>
          ) : (
            depositCap !== null && (
              <p className="text-[13px] text-muted-foreground">
                Up to {formatSol(depositCap)} SOL per vault during the beta.
              </p>
            )
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            disabled={!depLamports || !!depErr}
            onClick={() => void doDeposit()}
          >
            Deposit
          </Button>
          <Button size="lg" variant="ghost" onClick={() => onFinish(vault)}>
            Skip for now
          </Button>
        </div>
      </Wrap>
    );

  // choose
  return (
    <Wrap title={hasVaults ? "Add a vault" : "Create your vault"}>
      <p className="text-muted-foreground">
        Your SOL goes in a vault that opens only with two keys: your wallet and
        24 words you write on paper.
      </p>
      {restored && (
        <Alert variant="acid">
          <AlertTitle>No vault on this wallet yet</AlertTitle>
          <AlertDescription>
            If you made your vault with another wallet, connect that one. Or
            create a new vault here with the same 24 words.
          </AlertDescription>
        </Alert>
      )}
      {IS_DEVNET && short && <TestSol owner={owner} />}
      <div className="grid gap-3">
        {unlocked ? (
          <Choice
            title="Use the 24 words you entered"
            text="Same words, new vault."
            onClick={() => setStage("fee")}
            primary
          />
        ) : null}
        <Choice
          title={unlocked ? "Use new words" : "Get my 24 words"}
          text="Made on this device. You write them down."
          onClick={() => setStage("phrase")}
          primary={!unlocked}
        />
        <Choice
          title="I hold a rescue phrase"
          text="Move a vault to this wallet, after 7 days."
          onClick={onRescue}
        />
        {!unlocked && (
          <Choice
            title="I already have my 24 words"
            text={
              hasVaults
                ? "Enter them to use your vaults."
                : "Use them for this new vault."
            }
            onClick={() => setStage("restore")}
          />
        )}
      </div>
      {onCancel && (
        <Button variant="ghost" className="w-fit" onClick={onCancel}>
          {hasVaults ? "Back to my vaults" : "Back"}
        </Button>
      )}
    </Wrap>
  );
}

function Choice({
  title,
  text,
  onClick,
  primary,
}: {
  title: string;
  text: string;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group flex min-h-20 flex-col justify-center gap-1 border p-4 text-left transition-colors",
        primary
          ? "border-acid/60 bg-acid/[0.04] hover:border-acid"
          : "border-border hover:border-foreground/45",
      )}
    >
      <span className="text-base font-medium [font-stretch:110%]">{title}</span>
      <span className="text-[13px] text-muted-foreground">{text}</span>
    </button>
  );
}

function Wrap({
  step,
  title,
  children,
}: {
  step?: number;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col px-4 pt-6 pb-16 md:pt-12">
      <section className="flex flex-col gap-5 border border-border bg-card/85 p-5 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.9)] backdrop-blur-md sm:p-6">
        {step && <Steps n={step} />}
        {title && (
          <h1 className={cn("d5-title text-2xl md:text-3xl", step && "-mt-2")}>
            {title}
          </h1>
        )}
        {children}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ vault screen (v2: one centered card)

/** Vault picker: "Vault 0 ▾", the list with balances, the address to copy, "New vault". */
function VaultPicker({
  views,
  selected,
  setSelected,
  onNew,
  disabled,
}: {
  views: VaultView[];
  selected: VaultView;
  setSelected: (a: Address) => void;
  onNew: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const v = selected.vault;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            className="-ml-3 h-11 gap-1.5 px-3 text-[15px]"
            disabled={disabled}
          >
            Vault {String(v.vaultId)}
            <ChevronDown className="size-4 text-muted-foreground" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-72 gap-0 rounded-none p-1">
        <ul>
          {views.map((x) => (
            <li key={x.vault.address} className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  setSelected(x.vault.address);
                  setOpen(false);
                }}
                aria-current={
                  x.vault.address === v.address ? "true" : undefined
                }
                className={cn(
                  "flex min-h-12 flex-1 items-center justify-between gap-3 px-3 text-left transition-colors hover:bg-foreground/[0.06]",
                  x.vault.address === v.address && "bg-foreground/[0.05]",
                )}
              >
                <span className="flex items-center gap-2 text-sm">
                  {x.vault.address === v.address && (
                    <span className="size-1.5 rounded-full bg-acid" />
                  )}
                  Vault {String(x.vault.vaultId)}
                  {x.verified === false && (
                    <span className="text-[12px] text-destructive">
                      other phrase
                    </span>
                  )}
                  {x.vault.status === "closed" && (
                    <span className="text-[12px] text-muted-foreground">
                      closed
                    </span>
                  )}
                </span>
                <Sol
                  lamports={x.vault.lamports}
                  digits={4}
                  className="text-[13px] text-muted-foreground"
                />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-1">
          <span className="font-mono text-[12px] text-muted-foreground">
            {shortAddress(v.address, 6)}
          </span>
          <CopyButton value={v.address} label="Copy vault address" />
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onNew();
          }}
          className="flex min-h-11 w-full items-center px-3 text-left text-sm transition-colors hover:bg-foreground/[0.06]"
        >
          + New vault
        </button>
      </PopoverContent>
    </Popover>
  );
}

/** Stakes: amount, validator, state in plain words, and the matching action (Unstake or Collect). */
function Stakes({
  view,
  commissionCap,
  onPick,
  disabled,
}: {
  view: VaultView;
  /** Current commission from the config: the program takes the lower of the two (stake.rs). */
  commissionCap: number | null;
  onPick: (k: Kind, index: number) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (view.stakes.length === 0) return null;
  return (
    <section aria-labelledby="stakes-h" className="flex flex-col gap-2">
      <h2 id="stakes-h" className="px-1 text-[13px] text-muted-foreground">
        Your stakes
      </h2>
      <ul className="border border-border bg-card/70 backdrop-blur-md">
        {view.stakes.map((s) => {
          const rewards =
            s.lamports > s.principal ? s.lamports - s.principal : 0n;
          return (
            <li key={s.index} className="border-b border-border last:border-b-0">
            <div className="flex min-h-16 items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0">
                <p className="text-[15px] tabular-nums">
                  <Sol lamports={s.lamports} digits={4} />
                  {rewards > 0n && (
                    <span className="ml-2 text-[12px] text-acid">
                      +{formatSol(rewards, 6)}
                    </span>
                  )}
                </p>
                <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      s.phase === "active"
                        ? "bg-acid"
                        : s.phase === "inactive"
                          ? "bg-foreground"
                          : "bg-foreground/40 motion-safe:animate-pulse",
                    )}
                  />
                  {STAKE_STATUS[s.phase]}
                  <span className="truncate font-mono">
                    · {s.voter ? shortAddress(s.voter, 4) : "–"}
                  </span>
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-11 shrink-0 gap-1 px-2 text-[13px] text-muted-foreground md:h-9"
                aria-expanded={open === s.index}
                aria-controls={`stake-${s.index}`}
                onClick={() => setOpen(open === s.index ? null : s.index)}
              >
                Details
                <ChevronDown
                  className={cn(
                    "size-4 transition-transform",
                    open === s.index && "rotate-180",
                  )}
                />
              </Button>
              {(s.phase === "active" || s.phase === "activating") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-11 shrink-0 md:h-9"
                  disabled={disabled}
                  onClick={() => onPick("unstake", s.index)}
                >
                  Unstake
                </Button>
              )}
              {s.phase === "inactive" && (
                <Button
                  size="sm"
                  className="h-11 shrink-0 md:h-9"
                  disabled={disabled}
                  onClick={() => onPick("collect", s.index)}
                >
                  Collect
                </Button>
              )}
            </div>
            {open === s.index && (
              <StakeDetails
                id={`stake-${s.index}`}
                stake={s}
                bps={
                  commissionCap === null
                    ? s.commissionBps
                    : Math.min(s.commissionBps, commissionCap)
                }
              />
            )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A stake's "Details" panel: where it is placed, what it has earned, the measured yield. */
function StakeDetails({
  id,
  stake: s,
  bps,
}: {
  id: string;
  stake: VaultView["stakes"][number];
  bps: number;
}) {
  const [ctx, setCtx] = useState<StakeContext | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    stakeContext(s.voter).then(setCtx, () => setErr(true));
  }, [s.voter]);
  const rewards = s.lamports > s.principal ? s.lamports - s.principal : 0n;
  const ours = feeOf(rewards, bps);
  const net = rewards - ours;
  const epochs = ctx
    ? earningEpochs(s.activationEpoch, s.deactivationEpoch, ctx.epoch)
    : 0;
  const rent = ctx && s.principal > ctx.stakeRent ? ctx.stakeRent : 0n;
  const apy = ctx
    ? annualRate(net, s.principal - rent, epochs, ctx.slotsInEpoch)
    : null;
  // first reward: start of epoch activation + 2
  const firstIn =
    ctx && s.activationEpoch !== null && epochs === 0
      ? Number(
          (s.activationEpoch + 2n - ctx.epoch) * ctx.slotsInEpoch -
            ctx.slotIndex,
        ) * SLOT_SECONDS
      : null;
  const soon = (sec: number) =>
    sec < 3600
      ? `in about ${Math.max(1, Math.round(sec / 60))} min`
      : sec < 48 * 3600
        ? `in about ${Math.round(sec / 3600)} h`
        : `in about ${Math.round(sec / 86400)} days`;
  const pct = (x: number) =>
    `${(x * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  return (
    <dl id={id} className="border-t border-border/70 bg-background/40 px-4 py-1">
      <Row k="Validator" mono>
        {s.voter ? (
          <a
            className="d5-inlink"
            href={explorerAccount(s.voter)}
            target="_blank"
            rel="noopener"
          >
            {shortAddress(s.voter, 6)}
          </a>
        ) : (
          "none"
        )}
      </Row>
      <Row k="Validator fee">
        {ctx
          ? ctx.validatorCommission === null
            ? "not voting now"
            : `${ctx.validatorCommission}% of rewards`
          : err
            ? "unavailable"
            : "…"}
      </Row>
      <Row k="Status">
        {STAKE_STATUS[s.phase]}
        {s.activationEpoch !== null && ` · since epoch ${s.activationEpoch}`}
      </Row>
      <Row k="You staked">
        {ctx ? <Sol lamports={s.principal - rent} digits={6} /> : "…"}
      </Row>
      {rent > 0n && (
        <Row k="Account rent, back at collect">
          <Sol lamports={rent} digits={6} />
        </Row>
      )}
      <Row k="Earned so far">
        <Sol lamports={rewards} digits={6} />
      </Row>
      <Row k={`Our commission (${formatBps(bps)})`}>
        <Sol lamports={ours} digits={6} />
      </Row>
      <Row k="Yours when you unstake" strong>
        <Sol lamports={s.principal + net} digits={6} />
      </Row>
      <Row k="Yearly rate">
        {apy !== null
          ? `≈ ${pct(apy)} after all fees, measured on your ${epochs} epoch${epochs > 1 ? "s" : ""} of rewards`
          : firstIn !== null && firstIn > 0
            ? `after the first rewards, ${soon(firstIn)}`
            : ctx
              ? ctx.slotsInEpoch < 100_000n
                ? "not measured on a test network"
                : "after the first rewards"
              : err
                ? "unavailable"
                : "…"}
      </Row>
    </dl>
  );
}

/** Vault settings: rescue phrase and protection key. */
function Settings({
  view,
  onPick,
  disabled,
}: {
  view: VaultView;
  onPick: (k: Kind) => void;
  disabled?: boolean;
}) {
  const v = view.vault;
  const row = (k: Kind, title: string, status: string, action: string) => (
    <li className="flex min-h-16 items-center justify-between gap-3 border-b border-border px-4 py-2.5 last:border-b-0">
      <div className="min-w-0">
        <p className="text-[15px]">{title}</p>
        <p className="text-[12px] text-muted-foreground">{status}</p>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="h-11 shrink-0 md:h-9"
        disabled={disabled}
        onClick={() => {
          onPick(k);
          document
            .getElementById("action-card")
            ?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      >
        {action}
      </Button>
    </li>
  );
  return (
    <section aria-labelledby="settings-h" className="flex flex-col gap-2">
      <h2 id="settings-h" className="px-1 text-[13px] text-muted-foreground">
        Settings
      </h2>
      <ul className="border border-border bg-card/70 backdrop-blur-md">
        {row(
          "rescue",
          "Rescue phrase",
          v.pending
            ? "A request is pending"
            : v.recovery
              ? "On · can take over after 7 days"
              : "Off · losing your wallet or 24 words locks the vault",
          v.recovery ? "Manage" : "Set up",
        )}
        {row(
          "rotate",
          "Protection key",
          `#${v.keyIndex} · ${view.signaturesLeft} uses left`,
          "Renew",
        )}
      </ul>
    </section>
  );
}

function Backdrop({
  signing,
  burn,
}: {
  leaf?: number;
  signing: boolean;
  burn: number;
}) {
  return <DotField signing={signing} burn={burn} />;
}

function DashSkeleton() {
  return (
    <main
      className="mx-auto flex w-full max-w-[480px] flex-col gap-5 px-4 pt-8 md:pt-12"
      aria-busy="true"
      aria-label="Loading your vaults"
    >
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-16 w-56" />
      <Skeleton className="h-[420px] w-full" />
    </main>
  );
}

function Dashboard({
  views,
  selected,
  setSelected,
  owner,
  config,
  bal,
  flow,
  onPq,
  refresh,
  onNew,
  signing,
  burn,
}: {
  views: VaultView[];
  selected: VaultView;
  setSelected: (a: Address) => void;
  owner: Address;
  config: ReturnType<typeof useConfig>["config"];
  bal: bigint | null;
  flow: ReturnType<typeof useFlow>;
  onPq: (pq: boolean) => void;
  refresh: () => void;
  onNew: () => void;
  signing: boolean;
  burn: number;
}) {
  const unlocked = useUnlocked();
  const [kind, setKind] = useState<Kind>("deposit");
  const [stakeIndex, setStakeIndex] = useState<number | null>(null);
  const [interrupted, setInterrupted] = useState<ActionInput | null>(null);
  const [ask, setAsk] = useState(0);
  /** True between the click on "Enter 24 words" and the next tab change. */
  const [askFresh, setAskFresh] = useState(false);
  const v = selected.vault;

  useEffect(() => {
    let live = true;
    interruptedAction(selected).then(
      (i) => live && setInterrupted(i),
      () => live && setInterrupted(null),
    );
    return () => {
      live = false;
    };
  }, [selected]);

  const pick = (k: Kind, index: number | null = null) => {
    if (flow.busy) return;
    if (flow.state.phase !== "idle") flow.reset();
    setAskFresh(false);
    setKind(k);
    setStakeIndex(index);
    if (k === "unstake" || k === "collect")
      document
        .getElementById("action-card")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const other = selected.verified === false;
  const low = selected.signaturesLeft < LOW_SIGNATURES;
  const staked = selected.stakes.reduce((s, x) => s + x.lamports, 0n);

  return (
    <main className="relative isolate">
      <Backdrop leaf={v.nextLeaf} signing={signing} burn={burn} />
      <div className="mx-auto flex w-full max-w-[480px] flex-col gap-5 px-4 pt-6 pb-16 md:pt-10">
        <div className="flex min-w-0 flex-col gap-5">
          <h1 className="sr-only">Your vault</h1>
          <header className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-3">
              <VaultPicker
                views={views}
                selected={selected}
                setSelected={setSelected}
                onNew={onNew}
                disabled={flow.busy}
              />
              {v.status === "closed" ? (
                <span className="text-[13px] text-muted-foreground">
                  Closed
                </span>
              ) : !unlocked ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-11 md:h-9"
                  disabled={flow.busy}
                  onClick={() => {
                    if (!NEEDS_WORDS.has(kind)) pick("withdraw");
                    setAsk((n) => n + 1);
                    setAskFresh(true);
                    document
                      .getElementById("action-card")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  Enter 24 words
                </Button>
              ) : (
                <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-acid shadow-[0_0_8px_var(--acid)]" />
                  Protected by 2 keys
                </span>
              )}
            </div>
            <p className="sr-only">Balance</p>
            <p className="min-w-0">
              <BigSol lamports={v.lamports} size="card" />
            </p>
            {staked > 0n && (
              <p className="text-[14px] text-muted-foreground tabular-nums">
                <Sol lamports={withdrawable(v)} digits={4} unit={false} />{" "}
                available · <Sol lamports={staked} digits={4} unit={false} />{" "}
                staked
              </p>
            )}
          </header>

          {other && (
            <Alert variant="destructive">
              <AlertTitle>Not opened by the 24 words you entered</AlertTitle>
              <AlertDescription>
                This vault belongs to your wallet but uses other words. Lock,
                then enter the ones you wrote down for it.
              </AlertDescription>
            </Alert>
          )}
          {!other && (
            <PendingRescueBanner
              vault={v}
              onOpen={() => pick("cancelrescue")}
            />
          )}
          {!other && low && selected.signaturesLeft > 0 && (
            <Alert variant="acid">
              <AlertTitle>
                Your protection key has {selected.signaturesLeft} uses left
              </AlertTitle>
              <AlertDescription>
                Renew it soon. Same 24 words, nothing else changes.
                <Button
                  size="sm"
                  className="mt-2 w-fit"
                  onClick={() => pick("rotate")}
                >
                  Renew key
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <div id="action-card" className="scroll-mt-20">
            <ActionCard
              key={`${v.address}:${kind}:${stakeIndex ?? ""}`}
              kind={kind}
              setKind={(k, i) => pick(k, i ?? null)}
              view={selected}
              config={config}
              owner={owner}
              unlocked={unlocked}
              walletBal={bal}
              flow={flow}
              interrupted={interrupted}
              stakeIndex={stakeIndex}
              onPq={onPq}
              onDone={refresh}
              askSignal={ask}
              askOnMount={askFresh}
            />
          </div>

          <Stakes
            view={selected}
            commissionCap={config?.commissionBps ?? null}
            onPick={(k, i) => pick(k, i)}
            disabled={flow.busy}
          />
          {v.status === "open" && !other && (
            <Settings
              view={selected}
              onPick={(k) => pick(k)}
              disabled={flow.busy}
            />
          )}
          <RescueRequests owner={owner} flow={flow} onDone={refresh} />
        </div>
        <div className="contents">
          <ActivityPanel
            key={v.address}
            vault={v.address}
            refreshKey={`${v.lamports}:${selected.stakes.length}`}
          />
        </div>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ root
export default function App() {
  useEffect(() => {
    registerDevWallet();
    startWalletDiscovery();
  }, []);
  const w = useWallet();
  const { config } = useConfig();
  const { vaults, error, loading, refresh } = useVaults(w.owner);
  const flow = useFlow();
  const [bal, setBal] = useState<bigint | null>(null);
  const [selected, setSelected] = useState<Address | null>(null);
  const [creating, setCreating] = useState<
    false | "choose" | "phrase" | "restore" | "rescue"
  >(false);
  const unlocked = useUnlocked();
  // vault just created: wait until it shows up in the on-chain read rather than flashing the preview
  const [awaiting, setAwaiting] = useState<Address | null>(null);
  const [pq, setPq] = useState(false);
  const [burn, setBurn] = useState(0);
  const views = useLatest(vaults);

  const loadBal = useCallback(() => {
    if (!w.owner) return setBal(null);
    walletBalance(w.owner).then(setBal, () => setBal(null));
  }, [w.owner]);
  useEffect(() => {
    loadBal();
    // the test wallet airdrop lands right after connecting: re-read the balance a bit later
    const t1 = setTimeout(loadBal, 2500);
    const t2 = setInterval(loadBal, 15_000);
    return () => {
      clearTimeout(t1);
      clearInterval(t2);
    };
  }, [loadBal]);

  // the leaf burns when the "execute" transaction of a protected action is sent
  const burned = useRef(false);
  useEffect(() => {
    const s: FlowState = flow.state;
    if (s.phase === "sending" && s.label === "execute") {
      if (pq && !burned.current) setBurn((b) => b + 1);
      burned.current = true;
    } else if (s.phase !== "sending") burned.current = false;
  }, [flow.state, pq]);
  const signing =
    pq &&
    (flow.state.phase === "preparing" ||
      flow.state.phase === "wallet" ||
      flow.state.phase === "sending");

  const after = useCallback(() => {
    void refresh();
    loadBal();
  }, [refresh, loadBal]);
  // refresh when a stake changes state (short epochs locally)
  useEffect(() => {
    if (!w.owner) return;
    const t = setInterval(() => !flow.busy && void refresh(), 20_000);
    return () => clearInterval(t);
  }, [w.owner, refresh, flow.busy]);

  const view = useMemo(
    () =>
      views?.find((x) => x.vault.address === selected) ?? views?.[0] ?? null,
    [views, selected],
  );

  let body: ReactNode;
  if (!w.owner)
    body = (
      <>
        <Backdrop leaf={0} signing={false} burn={0} />
        <main>
          <Preview
            owner={null}
            bal={null}
            config={config}
            unlocked={unlocked}
            onCreate={() => {}}
            onRestore={() => {}}
          />
        </main>
      </>
    );
  else if (error && !views)
    body = (
      <main className="mx-auto flex max-w-xl flex-col gap-4 px-5 py-16">
        <Alert variant="destructive">
          <AlertTitle>The Solana network cannot be reached</AlertTitle>
          <AlertDescription>
            Your vaults are safe on-chain. Check your connection, then try
            again.
          </AlertDescription>
        </Alert>
        <Button
          className="w-fit"
          onClick={() => void refresh()}
          disabled={loading}
        >
          {loading ? "Trying…" : "Try again"}
        </Button>
      </main>
    );
  else if (!views) body = <DashSkeleton />;
  else if (
    !creating &&
    awaiting &&
    !views.some((x) => x.vault.address === awaiting)
  )
    body = <DashSkeleton />;
  else if (!creating && views.length === 0)
    body = (
      <>
        <Backdrop leaf={0} signing={false} burn={0} />
        <main>
          <Preview
            owner={w.owner}
            bal={bal}
            config={config}
            unlocked={unlocked}
            onCreate={() => setCreating(unlocked ? "choose" : "phrase")}
            onRestore={() => setCreating("restore")}
            onRescue={() => setCreating("rescue")}
          />
          <div className="mx-auto w-full max-w-[480px] px-4 pb-16">
            <RescueRequests owner={w.owner} flow={flow} onDone={after} />
          </div>
        </main>
      </>
    );
  else if (creating === "rescue")
    body = (
      <>
        <Backdrop leaf={0} signing={signing} burn={burn} />
        <main>
          <RescueStart
            owner={w.owner}
            flow={flow}
            onPq={setPq}
            onCancel={() => {
              flow.reset();
              setCreating(false);
            }}
            onFinish={() => {
              setCreating(false);
              after();
            }}
          />
        </main>
      </>
    );
  else if (creating)
    body = (
      <>
        <Backdrop leaf={0} signing={signing} burn={burn} />
        <main>
          <Onboard
            owner={w.owner}
            hasVaults={views.length > 0}
            createFee={config?.createFee ?? null}
            depositCap={
              config && config.depositCap !== UNLIMITED_DEPOSIT_CAP
                ? config.depositCap
                : null
            }
            bal={bal}
            flow={flow}
            onPq={setPq}
            initial={creating}
            onRescue={() => setCreating("rescue")}
            onCancel={() => setCreating(false)}
            onFinish={(a) => {
              setCreating(false);
              if (a) {
                setSelected(a);
                setAwaiting(a);
              }
              after();
            }}
          />
        </main>
      </>
    );
  else if (view)
    body = (
      <Dashboard
        views={views}
        selected={view}
        setSelected={setSelected}
        owner={w.owner}
        config={config}
        bal={bal}
        flow={flow}
        onPq={setPq}
        refresh={after}
        onNew={() => {
          flow.reset();
          setCreating("choose");
        }}
        signing={signing}
        burn={burn}
      />
    );

  return (
    <div className="isolate min-h-svh bg-background text-foreground">
      <TopBar bal={bal} />
      <LiveBar />
      {error && views && (
        <div
          role="status"
          className="border-b border-destructive/40 bg-destructive/10 px-5 py-2 text-[13px]"
        >
          Showing the last known state: the network did not answer.{" "}
          <button
            className="underline underline-offset-2"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </div>
      )}
      {body}
    </div>
  );
}
