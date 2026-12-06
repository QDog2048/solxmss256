/** Progress of an action: post-quantum signature, wallet window, then each transaction in order. */
import type { FlowState } from "@/core";
import { shortAddress } from "@/core";
import { Button } from "../ui/button.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { cn } from "cn";
import { CopyButton, pad3 } from "./parts.tsx";

type Dot = "done" | "now" | "todo" | "fail";

function Line({
  state,
  title,
  detail,
}: {
  state: Dot;
  title: string;
  detail?: string;
}) {
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      <span
        aria-hidden
        className={cn(
          "relative z-10 mt-1 size-3 shrink-0 rounded-full border",
          state === "done" && "border-foreground bg-foreground",
          state === "now" &&
            "border-acid bg-acid shadow-[0_0_14px_var(--acid)] motion-safe:animate-pulse",
          state === "todo" && "border-foreground/35 bg-background",
          state === "fail" && "border-destructive bg-destructive",
        )}
      />
      <div className="min-w-0">
        <p
          className={cn(
            "text-sm",
            state === "todo" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {title}
        </p>
        {detail && (
          <p className="mt-0.5 text-[13px] text-muted-foreground">{detail}</p>
        )}
      </div>
    </li>
  );
}

const LABEL: Record<string, string> = {
  "write signature": "Write the post-quantum signature",
  "write new key proof": "Write the new key proof",
  "write rescue proof": "Write the rescue key proof",
  execute: "Execute in the vault",
};

export function FlowTrack({
  state,
  total,
  labels,
  leaf,
  pq,
  onRetry,
  onDiscard,
  onClose,
  doneText,
}: {
  state: FlowState;
  total: number;
  labels: string[];
  leaf: number | null;
  pq: boolean;
  onRetry: () => void;
  onDiscard: () => void;
  onClose: () => void;
  doneText: string;
}) {
  const p = state.phase;
  // Three steps in plain words: the phrase signs, the wallet approves, Solana
  // confirms. The detail (leaf number, transaction by transaction) stays readable once done.
  const failStep = p === "failed" ? state.step : -1;
  const pqDot: Dot =
    p === "preparing"
      ? "now"
      : p === "failed" && failStep === 0 && state.total === 0
        ? "fail"
        : "done";
  const walletDot: Dot =
    p === "preparing"
      ? "todo"
      : p === "wallet"
        ? "now"
        : p === "failed" && failStep === 0
          ? state.total === 0
            ? "todo"
            : "fail"
          : "done";
  const netDot: Dot =
    p === "done"
      ? "done"
      : p === "sending"
        ? "now"
        : p === "failed" && failStep > 0
          ? "fail"
          : "todo";
  const netDetail =
    p === "sending" && total > 1
      ? `Transaction ${state.step} of ${total}`
      : p === "sending"
        ? "A few seconds"
        : undefined;
  return (
    <div className="flex flex-col gap-5" aria-live="polite">
      <ol className="relative before:absolute before:top-2 before:bottom-2 before:left-[5.5px] before:w-px before:bg-border">
        {pq && (
          <Line
            state={pqDot}
            title="Sign with your 24 words"
            detail={
              p === "preparing"
                ? "On this device, about half a second"
                : undefined
            }
          />
        )}
        <Line
          state={walletDot}
          title="Approve in your wallet"
          detail={
            p === "wallet"
              ? total > 1
                ? `One window for ${total} transactions`
                : "One window"
              : undefined
          }
        />
        <Line
          state={netDot}
          title={p === "done" ? "Confirmed on Solana" : "Confirming on Solana"}
          detail={netDetail}
        />
      </ol>
      {p === "failed" && (
        <Alert variant="destructive">
          <AlertTitle>
            {state.step > 1 ? "It stopped halfway" : "Nothing was sent"}
          </AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      {p === "failed" && state.step > 1 && (
        <p className="text-[13px] text-muted-foreground">
          Part of it is already on Solana. Sending it again finishes it with the
          same signature.
        </p>
      )}
      {p === "failed" && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={onRetry} className="flex-1">
            {state.step > 1 ? "Send it again" : "Try again"}
          </Button>
          <Button variant="outline" onClick={onDiscard} className="flex-1">
            {state.step > 1 ? "Discard" : "Back"}
          </Button>
        </div>
      )}
      {p === "done" && (
        <>
          <p className="text-sm text-foreground">{doneText}</p>
          <details className="group/tx text-[12px] text-muted-foreground">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between transition-colors hover:text-foreground">
              Transaction details
              <span
                aria-hidden
                className="transition-transform group-open/tx:rotate-180"
              >
                ⌄
              </span>
            </summary>
            {pq && leaf !== null && (
              <p className="pb-1">Protection key leaf {pad3(leaf)} of 256</p>
            )}
            <ul className="flex flex-col gap-1">
              {state.signatures.map((s, i) => (
                <li
                  key={s}
                  className="flex items-center justify-between gap-2 font-mono"
                >
                  <span className="truncate">
                    {labels[i] ? `${LABEL[labels[i]] ?? labels[i]} · ` : ""}
                    {shortAddress(s, 8)}
                  </span>
                  <CopyButton value={s} label="Copy transaction signature" />
                </li>
              ))}
            </ul>
          </details>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </>
      )}
    </div>
  );
}
