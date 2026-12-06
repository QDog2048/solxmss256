/**
 * Recovery phrase, requester side and alert side:
 * - RescueStart: someone who holds the recovery phrase and a vault address opens a request,
 *   with NEW 24 words, for the connected wallet. It completes 7 days later.
 * - RescueRequests: the requests opened by this wallet, with the countdown and "Finish".
 * - PendingRescueBanner: on the targeted vault, the alert that leads to cancellation.
 * Both phrases stay in memory in this component, never in the session or on disk.
 */
import { useEffect, useRef, useState } from "react";
import { address, type Address } from "@solana/kit";
import {
  clusterTime,
  isAddress,
  lookupVault,
  plan,
  rescuePhraseMatches,
  shortAddress,
  useRescues,
  type useFlow,
  type Vault,
} from "@/core";
import type { Step } from "@qv/sdk";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { FlowTrack } from "./FlowTrack.tsx";
import { CreatePhrase, EnterPhrase, type PhraseCopy } from "./Phrase.tsx";
import { Countdown, Details, Hint, Line } from "./Actions.tsx";
import { Row, Sol } from "./parts.tsx";

type Flow = ReturnType<typeof useFlow>;

const NEW_WORDS_COPY: PhraseCopy = {
  title: "Write your new 24 words",
  intro:
    "After the rescue, these words and the wallet you are using now control the vault. The old words stop working.",
  bullets: [
    "Paper is safest. A downloaded file belongs offline, on a USB drive: not in a cloud folder, not next to your wallet.",
    "Keep it apart from your wallet phrase and from the rescue phrase.",
    "This app never asks for it outside this page.",
  ],
  quizIntro: "A quick check that the new words are written down.",
  file: { name: "safevaultq-new-24-words.txt", label: "SafeVaultQ: your new 24 words (second key after the rescue)" },
};

function useClusterNow() {
  const [now, setNow] = useState<bigint | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      clusterTime().then(
        (t) => live && setNow(t),
        () => {},
      );
    load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return now;
}

// ------------------------------------------------------------------ rescue request
export function RescueStart({
  owner,
  flow,
  onPq,
  onCancel,
  onFinish,
}: {
  owner: Address;
  flow: Flow;
  onPq: (pq: boolean) => void;
  onCancel: () => void;
  onFinish: () => void;
}) {
  const [stage, setStage] = useState<"find" | "phrase" | "words" | "review">(
    "find",
  );
  const [addrText, setAddrText] = useState("");
  const [vault, setVault] = useState<Vault | null>(null);
  const [findErr, setFindErr] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [rescue, setRescue] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [aware, setAware] = useState(false);
  const [running, setRunning] = useState(false);
  const prep = useRef<() => Promise<Step[]>>(async () => []);
  const now = useClusterNow();

  const find = async () => {
    setFindErr(null);
    const a = addrText.trim();
    if (!isAddress(a))
      return setFindErr(
        "Paste the vault address you wrote down with the rescue phrase.",
      );
    setLooking(true);
    const v = await lookupVault(address(a));
    setLooking(false);
    if (!v) return setFindErr("No vault at this address on this network.");
    if (v.status !== "open") return setFindErr("This vault is closed.");
    if (!v.recovery) return setFindErr("This vault has no rescue phrase.");
    if (v.pending)
      return setFindErr("A rescue request is already pending on this vault.");
    if (v.authority === owner)
      return setFindErr("This wallet already controls this vault.");
    setVault(v);
    setStage("phrase");
  };

  if (running && flow.state.phase !== "idle")
    return (
      <Shell title="Opening the rescue request">
        <FlowTrack
          state={flow.state}
          total={3}
          labels={[
            "Write the rescue key proof",
            "Write the new key proof",
            "Open the request",
          ]}
          leaf={null}
          pq
          onRetry={() => void flow.run(owner, prep.current)}
          onDiscard={() => {
            flow.reset();
            setRunning(false);
          }}
          onClose={() => {
            flow.reset();
            setRunning(false);
            onFinish();
          }}
          doneText="Request open. Come back in 7 days to finish it. Keep your new 24 words safe."
        />
      </Shell>
    );

  if (stage === "words")
    return (
      <Shell>
        <CreatePhrase
          steps={false}
          copy={NEW_WORDS_COPY}
          onBack={() => setStage("phrase")}
          onReady={(p) => {
            setFresh(p);
            setStage("review");
          }}
        />
      </Shell>
    );

  if (stage === "phrase" && vault)
    return (
      <Shell title="Enter the rescue phrase">
        <p className="text-muted-foreground">
          The 24 rescue words written down for vault{" "}
          <span className="font-mono">{shortAddress(vault.address, 6)}</span>.
          They stay in this tab.
        </p>
        <EnterPhrase
          compact
          label="Rescue phrase"
          submitLabel="Check"
          onPhrase={(p) => {
            if (!rescuePhraseMatches(vault, p)) return false;
            setRescue(p);
            return true;
          }}
          onDone={() => setStage("words")}
          onCancel={() => setStage("find")}
        />
      </Shell>
    );

  if (stage === "review" && vault && rescue && fresh)
    return (
      <Shell title="Open the rescue request">
        <Line k="Vault" strong>
          <span className="font-mono text-[13px]">
            {shortAddress(vault.address, 6)}
          </span>
        </Line>
        <Line k="Balance" strong>
          <Sol lamports={vault.lamports} digits={4} />
        </Line>
        <Details>
          <Row k="Vault" mono>
            {vault.address}
          </Row>
          <Row k="Balance">
            <Sol lamports={vault.lamports} digits={4} />
          </Row>
          <Row k="New wallet" mono>
            {owner}
          </Row>
          <Row k="Can finish">
            {now !== null ? (
              <Countdown at={now + 604_800n} now={now} />
            ) : (
              "in 7 days"
            )}
          </Row>
          <Row k="Network fees">about 0.00002 SOL, 3 transactions</Row>
        </Details>
        <Line k="Wait" strong>
          7 days
        </Line>
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <Checkbox
            checked={aware}
            onCheckedChange={(c) => setAware(c === true)}
            className="mt-0.5"
          />
          <span className="text-sm">
            I understand the current holder of the vault&apos;s 24 words can
            cancel this request during the 7 days.
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            disabled={!aware || flow.busy}
            onClick={async () => {
              setRunning(true);
              onPq(true);
              prep.current = () =>
                plan.startRescue(vault.address, rescue, fresh, owner);
              const ok = await flow.run(
                owner,
                prep.current,
                "Signing with the rescue key",
              );
              if (ok) {
                setRescue(null);
                setFresh(null);
              }
            }}
          >
            Open the request
          </Button>
          <Button size="lg" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
        <Hint>
          The rescue key signs in this tab. The 7 days are counted by the Solana
          network clock, not this device.
        </Hint>
      </Shell>
    );

  return (
    <Shell title="Rescue a vault">
      <p className="text-muted-foreground">
        For someone who holds a vault&apos;s rescue phrase. The vault moves to
        the wallet you are using now, with new 24 words, 7 days after you start.
        Its current holder can cancel during that time.
      </p>
      <div className="flex flex-col gap-2">
        <label
          htmlFor="rescue-vault"
          className="text-[13px] text-muted-foreground"
        >
          Vault address
        </label>
        <Input
          id="rescue-vault"
          value={addrText}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          aria-invalid={findErr ? true : undefined}
          onChange={(e) => {
            setFindErr(null);
            setAddrText(e.target.value);
          }}
          placeholder="The address written next to the rescue phrase"
        />
        {findErr && <p className="text-[13px] text-destructive">{findErr}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="lg"
          disabled={!addrText.trim() || looking}
          onClick={() => void find()}
        >
          {looking ? "Looking…" : "Continue"}
        </Button>
        <Button size="lg" variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
    </Shell>
  );
}

function Shell({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col px-4 pt-6 pb-16 md:pt-12">
      <section className="flex flex-col gap-5 border border-border bg-card/85 p-5 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.9)] backdrop-blur-md sm:p-6">
        {title && <h1 className="d5-title text-2xl md:text-3xl">{title}</h1>}
        {children}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ requests opened by this wallet
export function RescueRequests({
  owner,
  flow,
  onDone,
}: {
  owner: Address;
  flow: Flow;
  onDone: () => void;
}) {
  const { list, now, refresh } = useRescues(owner);
  const [busy, setBusy] = useState<Address | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (list.length === 0 || now === null) return null;
  return (
    <section aria-labelledby="rescues-h" className="flex flex-col gap-2">
      <h2 id="rescues-h" className="px-1 text-[13px] text-muted-foreground">
        Your rescue requests
      </h2>
      <ul className="border border-border bg-card/70 backdrop-blur-md">
        {list.map((v) => {
          const ready = now >= v.pending!.unlockAt;
          return (
            <li
              key={v.address}
              className="flex min-h-16 items-center justify-between gap-3 border-b border-border px-4 py-2.5 last:border-b-0"
            >
              <div className="min-w-0">
                <p className="text-[15px] tabular-nums">
                  <Sol lamports={v.lamports} digits={4} />{" "}
                  <span className="font-mono text-[12px] text-muted-foreground">
                    {shortAddress(v.address, 4)}
                  </span>
                </p>
                <p className="text-[12px] text-muted-foreground">
                  {ready ? "Ready to finish" : "Can finish"}{" "}
                  <Countdown at={v.pending!.unlockAt} now={now} />
                </p>
              </div>
              <Button
                size="sm"
                className="h-11 shrink-0 md:h-9"
                disabled={!ready || flow.busy || busy !== null}
                onClick={async () => {
                  setBusy(v.address);
                  setErr(null);
                  const ok = await flow.run(
                    owner,
                    () => plan.finishRescue(v.address),
                    "Preparing the transaction",
                  );
                  setBusy(null);
                  if (!ok)
                    setErr("The rescue did not finish. Refresh and try again.");
                  flow.reset();
                  void refresh();
                  onDone();
                }}
              >
                {busy === v.address ? "Finishing…" : "Finish"}
              </Button>
            </li>
          );
        })}
      </ul>
      {err && <p className="px-1 text-[13px] text-destructive">{err}</p>}
      <p className="px-1 text-[12px] text-muted-foreground">
        After it finishes, open the vault with the new 24 words you wrote down.
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ alert on the targeted vault
export function PendingRescueBanner({
  vault,
  onOpen,
}: {
  vault: Vault;
  onOpen: () => void;
}) {
  const now = useClusterNow();
  if (!vault.pending) return null;
  return (
    <Alert variant="destructive">
      <AlertTitle>A rescue request is pending on this vault</AlertTitle>
      <AlertDescription>
        Another wallet used the rescue phrase. If it was not you, cancel it with
        your 24 words. Otherwise that wallet takes the vault{" "}
        {now !== null ? (
          <Countdown at={vault.pending.unlockAt} now={now} />
        ) : (
          "in a few days"
        )}
        .
        <Button size="sm" className="mt-3 w-fit" onClick={onOpen}>
          Review and cancel
        </Button>
      </AlertDescription>
    </Alert>
  );
}
