/**
 * App preview: the app is shown as if it could be used, but everything is locked until a wallet is
 * connected; one click leads to creating the 24 words. Same screen as the vault:
 * zero balance, card with the three tabs, usable fields, real fees read on-chain. The main button leads
 * to the next step: connect the wallet, then create the vault. Nothing is signed or sent from this screen.
 */
import { useState } from "react";
import type { Address } from "@solana/kit";
import {
  connect,
  feeOf,
  formatBps,
  formatSol,
  MIN_DELEGATION_LAMPORTS,
  parseSol,
  shortAddress,
  UNLIMITED_DEPOSIT_CAP,
  useWallet,
  type Config,
} from "@/core";
import { Button } from "../ui/button.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { cn } from "cn";
import { AmountBox, Details, Hint, Line } from "./Actions.tsx";
import { BigSol, Row, Sol } from "./parts.tsx";
import { IS_DEVNET } from "./TestSol.tsx";

type Tab = "deposit" | "withdraw" | "stake";
const TABS: { k: Tab; label: string }[] = [
  { k: "deposit", label: "Deposit" },
  { k: "withdraw", label: "Withdraw" },
  { k: "stake", label: "Stake" },
];

/** List of browser wallets (Wallet Standard). */
export function WalletList() {
  const w = useWallet();
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {w.wallets.map((x) => (
          <li key={x.name}>
            <Button
              variant="outline"
              size="lg"
              className="h-14 w-full justify-between px-4"
              disabled={w.connecting}
              onClick={() => void connect(x)}
            >
              <span className="flex items-center gap-3">
                <img src={x.icon} alt="" className="size-6" />
                {x.name}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {w.connecting ? "waiting…" : "connect"}
              </span>
            </Button>
          </li>
        ))}
        {w.wallets.length === 0 && (
          <li className="border border-border p-4 text-sm text-muted-foreground">
            No Solana wallet found in this browser. Install Phantom, Solflare or
            Backpack, then reload.
          </li>
        )}
      </ul>
      {w.error && (
        <Alert variant="destructive">
          <AlertTitle>The wallet did not connect</AlertTitle>
          <AlertDescription>
            {/reject|denied|declin|cancel/i.test(w.error)
              ? "You declined the request. Try again when ready."
              : w.error}
          </AlertDescription>
        </Alert>
      )}
      {IS_DEVNET && (
        <p className="text-[12px] text-muted-foreground">
          Devnet beta: no real SOL needed, you get free test SOL after
          connecting.
        </p>
      )}
    </div>
  );
}

export function Preview({
  owner,
  bal,
  config,
  unlocked,
  onCreate,
  onRestore,
  onRescue,
}: {
  /** null: no wallet connected. Otherwise: wallet connected, no vault. */
  owner: Address | null;
  bal: bigint | null;
  config: Config | null;
  unlocked: boolean;
  onCreate: () => void;
  onRestore: () => void;
  /** Opens "Rescue a vault"; absent while no wallet is connected. */
  onRescue?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("deposit");
  const [pickWallet, setPickWallet] = useState(false);
  const [text, setText] = useState("");
  const amount = text.trim() ? parseSol(text) : null;
  const bad =
    text.trim() !== "" && (amount === null || amount === 0n)
      ? "Enter an amount above zero, like 1.5."
      : null;
  const connected = owner !== null;

  const cta = connected
    ? unlocked
      ? "Create your vault with your 24 words"
      : "Create your vault"
    : "Connect wallet";
  const go = () => (connected ? onCreate() : setPickWallet(true));

  const bps = config?.withdrawFeeBps ?? null;
  const fee = amount && bps !== null ? feeOf(amount, bps) : null;
  const cap =
    config && config.depositCap !== UNLIMITED_DEPOSIT_CAP
      ? config.depositCap
      : null;

  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-5 px-4 pt-6 pb-16 md:pt-10">
      <div className="flex min-w-0 flex-col gap-5">
        <h1 className="sr-only">SafeVaultQ app</h1>
        <header className="flex flex-col gap-1">
          <div className="flex min-h-11 items-center justify-between gap-3">
            <span className="text-[15px]">Your vault</span>
            <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-foreground/30" />
              {connected ? "No vault yet" : "Not connected"}
            </span>
          </div>
          <p className="min-w-0 opacity-60">
            <BigSol lamports={0n} size="card" />
          </p>
          <p className="text-[14px] text-muted-foreground">
            Your SOL, behind two keys: your wallet and 24 words on paper.
          </p>
        </header>

        <section
          aria-label="Actions preview"
          className="border border-border bg-card/85 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.9)] backdrop-blur-md"
        >
          {pickWallet && !connected ? (
            <>
              <div className="flex min-h-12 items-center justify-between border-b border-border pr-1.5 pl-4">
                <h2 className="text-[15px]">Connect your wallet</h2>
                <Button
                  variant="ghost"
                  className="h-11"
                  onClick={() => setPickWallet(false)}
                >
                  Back
                </Button>
              </div>
              <div className="flex flex-col gap-4 p-4 sm:p-5">
                <p className="text-[13px] text-muted-foreground">
                  Your wallet is your first key. Next, you write down 24 words:
                  your second key.
                </p>
                <WalletList />
              </div>
            </>
          ) : (
            <>
              <div
                role="tablist"
                aria-label="Actions"
                className="flex border-b border-border pl-2"
              >
                {TABS.map((t) => (
                  <button
                    key={t.k}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.k}
                    onClick={() => setTab(t.k)}
                    className={cn(
                      "relative min-h-12 px-3 text-[15px] transition-colors",
                      tab === t.k
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t.label}
                    {tab === t.k && (
                      <span className="absolute inset-x-3 bottom-0 h-0.5 bg-acid" />
                    )}
                  </button>
                ))}
              </div>
              <div className="flex flex-col gap-4 p-4 sm:p-5">
                {tab === "deposit" && (
                  <>
                    <AmountBox
                      id="pv-dep"
                      label="You deposit"
                      value={text}
                      onChange={setText}
                      error={bad}
                      max={connected ? bal : null}
                      maxLabel="Wallet"
                    />
                    <Line k="Fee">Free</Line>
                    <Details>
                      <Row k="From">
                        {connected ? shortAddress(owner) : "Your wallet"}
                      </Row>
                      <Row k="To">Your vault</Row>
                      {cap !== null && (
                        <Row k="Beta limit">
                          Up to {formatSol(cap)} SOL per vault
                        </Row>
                      )}
                      <Row k="To take it out">
                        Your wallet and your 24 words
                      </Row>
                    </Details>
                  </>
                )}
                {tab === "withdraw" && (
                  <>
                    <AmountBox
                      id="pv-wd"
                      label="You withdraw"
                      value={text}
                      onChange={setText}
                      error={bad}
                      max={null}
                      maxLabel="Available"
                    />
                    <Line k="You receive" strong>
                      {amount && fee !== null ? (
                        <Sol lamports={amount - fee} />
                      ) : (
                        "–"
                      )}
                    </Line>
                    <Line
                      k={`Fee${bps !== null ? ` · ${formatBps(bps)}` : ""}`}
                    >
                      {fee !== null ? (
                        <Sol lamports={fee} />
                      ) : bps === null ? (
                        <Skeleton className="ml-auto h-4 w-24" />
                      ) : (
                        "–"
                      )}
                    </Line>
                    <Details>
                      <Row k="Send to">
                        Your wallet, or any address you choose
                      </Row>
                      <Row k="Needs">Your wallet and your 24 words</Row>
                    </Details>
                  </>
                )}
                {tab === "stake" && (
                  <>
                    <AmountBox
                      id="pv-st"
                      label="You stake"
                      value={text}
                      onChange={setText}
                      error={bad}
                      max={null}
                      maxLabel="Available"
                    />
                    <Line k="Fees on rewards">
                      {config ? (
                        `${formatBps(config.commissionBps)} + validator fee`
                      ) : (
                        <Skeleton className="ml-auto h-4 w-32" />
                      )}
                    </Line>
                    <Line k="Minimum">
                      <Sol lamports={MIN_DELEGATION_LAMPORTS} digits={0} />
                    </Line>
                    <Details>
                      <Row k="Validator">You pick one, low fees first</Row>
                      <Row k="While staked">
                        Your SOL stays behind both keys
                      </Row>
                    </Details>
                  </>
                )}
                <Button size="lg" className="w-full" onClick={go}>
                  {cta}
                </Button>
                <Hint>
                  {connected
                    ? "Nothing is sent until you create your vault."
                    : "Nothing happens until you connect."}
                </Hint>
              </div>
            </>
          )}
        </section>

        <div className="-mt-1 flex flex-col items-center gap-1 text-center text-[13px] text-muted-foreground">
          {connected
            ? !unlocked && (
                <Button
                  variant="outline"
                  className="h-11 w-full"
                  onClick={onRestore}
                >
                  I already have my 24 words
                </Button>
              )
            : null}
          {connected && onRescue && (
            <Button variant="ghost" className="h-11 w-full" onClick={onRescue}>
              I hold a rescue phrase for a vault
            </Button>
          )}
          {connected ? null : (
            <p>Already have a vault? Connect the wallet you made it with.</p>
          )}
        </div>

        <ol
          className="grid grid-cols-3 gap-2 border-t border-border pt-4 text-[12px] text-muted-foreground"
          aria-label="How it works"
        >
          {[
            "Connect your wallet",
            "Write 24 words on paper",
            "Deposit your SOL",
          ].map((x, i) => (
            <li key={x} className="flex flex-col gap-1">
              <span
                className={cn(
                  "font-mono text-[11px]",
                  (connected ? 1 : 0) > i ? "text-acid" : "text-foreground/60",
                )}
              >
                0{i + 1}
              </span>
              {x}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
