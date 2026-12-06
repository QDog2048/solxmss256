/**
 * Runs a flow: all transactions are signed in ONE wallet prompt,
 * then sent in order, each confirmed before the next.
 * If a step fails after the first, the post-quantum signature stays
 * reserved: redoing the same action resends it unchanged.
 */
import { useCallback, useState } from "react";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Signature,
} from "@solana/kit";
import type { Step } from "@qv/sdk";
import { rpc } from "./config.ts";
import { signAll } from "./wallet.ts";
import { explainError } from "./errors.ts";

export type FlowState =
  | { phase: "idle" }
  | { phase: "preparing"; note: string }
  | { phase: "wallet"; transactions: number }
  | { phase: "sending"; step: number; total: number; label: string }
  | { phase: "done"; signatures: string[] }
  | { phase: "failed"; step: number; total: number; message: string };

/**
 * Waits for confirmation. A network error while waiting is NOT a transaction failure:
 * keep polling. After the timeout, report "unknown", not "failed": the action may have gone through.
 */
export class UnconfirmedError extends Error {
  override name = "UnconfirmedError";
}
async function confirm(sig: Signature, timeoutMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let s;
    try {
      ({ value: [s] } = await rpc.getSignatureStatuses([sig], { searchTransactionHistory: true }).send());
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    if (s?.err) throw new Error(`Transaction failed: ${JSON.stringify(s.err, (_, v) => (typeof v === "bigint" ? Number(v) : v))}`);
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new UnconfirmedError(sig);
}

export async function execute(payer: Address, steps: Step[], onState: (s: FlowState) => void): Promise<string[]> {
  const total = steps.length;
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const unsigned = steps.map((s) => {
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
      (m) => appendTransactionMessageInstructions(s.instructions, m),
    );
    return new Uint8Array(getTransactionEncoder().encode(compileTransaction(msg)));
  });
  onState({ phase: "wallet", transactions: total });
  const signed = await signAll(unsigned);
  const sigs: string[] = [];
  for (let i = 0; i < total; i++) {
    onState({ phase: "sending", step: i + 1, total, label: steps[i]!.label });
    const tx = getTransactionDecoder().decode(signed[i]!);
    const sig = await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
    await confirm(sig);
    sigs.push(sig);
  }
  onState({ phase: "done", signatures: sigs });
  return sigs;
}

/** Hook: `run(prepare)` prepares (PQ signature included), gets it signed, sends, and tracks the state. */
export function useFlow() {
  const [state, setState] = useState<FlowState>({ phase: "idle" });
  const run = useCallback(async (payer: Address, prepare: () => Promise<Step[]>, note = "Signing with your post-quantum key") => {
    let step = 0;
    let total = 0;
    try {
      setState({ phase: "preparing", note });
      // let the browser paint the state before computing the key (~350 ms)
      await new Promise((r) => setTimeout(r, 30));
      const steps = await prepare();
      total = steps.length;
      return await execute(payer, steps, (s) => {
        if (s.phase === "sending") step = s.step;
        setState(s);
      });
    } catch (e) {
      // Node simulation logs: useful for support, never shown as is.
      const logs = (e as { context?: { logs?: string[] } })?.context?.logs ?? (e as { cause?: { context?: { logs?: string[] } } })?.cause?.context?.logs;
      if (logs) console.warn("simulation logs:\n" + logs.join("\n"));
      setState({ phase: "failed", step, total, message: explainError(logs ? new Error(`${e instanceof Error ? e.message : e}\n${logs.join("\n")}`) : e) });
      return null;
    }
  }, []);
  const reset = useCallback(() => setState({ phase: "idle" }), []);
  return { state, run, reset, busy: state.phase === "preparing" || state.phase === "wallet" || state.phase === "sending" };
}
