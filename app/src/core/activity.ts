/**
 * Recent activity: read from the chain, never stored.
 * - of a vault: its latest transactions (getSignaturesForAddress on the vault address);
 * - of the whole protocol: the program's latest transactions.
 * The type comes from our program's instruction tag; the amount, from the change in the vault balance
 * within the transaction (same source as the displayed balance). "Write signature" transactions (first half of a
 * protected action) and failures are skipped.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getBase58Encoder, type Address } from "@solana/kit";
import { TAG } from "@qv/sdk";
import { CLUSTER, RPC_URL } from "./config.ts";

export type ActivityKind =
  | "create"
  | "deposit"
  | "withdraw"
  | "rotate"
  | "close"
  | "stake"
  | "unstake"
  | "collect";
export interface Activity {
  signature: string;
  kind: ActivityKind;
  /** Change in the vault balance, as an absolute value; null when it means nothing (creation, key, unstake). */
  amount: bigint | null;
  /** Unix seconds; null if the node does not provide it. */
  time: number | null;
  vault: string;
}

const KIND: Partial<Record<number, ActivityKind>> = {
  [TAG.CREATE_VAULT]: "create",
  [TAG.DEPOSIT]: "deposit",
  [TAG.WITHDRAW]: "withdraw",
  [TAG.ROTATE_KEY]: "rotate",
  [TAG.CLOSE_VAULT]: "close",
  [TAG.STAKE]: "stake",
  [TAG.DEACTIVATE]: "unstake",
  [TAG.RECLAIM_STAKE]: "collect",
};
/** Position of the vault account in the instruction (sdk/src/instructions.ts). */
const VAULT_AT = (tag: number) => (tag === TAG.RECLAIM_STAKE ? 0 : 1);
const SHOW_AMOUNT: Record<ActivityKind, boolean> = {
  create: false,
  deposit: true,
  withdraw: true,
  rotate: false,
  close: true,
  stake: true,
  unstake: false,
  collect: true,
};

type RpcCall = { method: string; params: unknown[] };
/** JSON-RPC batch (the relay accepts 8 per call). */
async function batch<T>(calls: RpcCall[]): Promise<(T | null)[]> {
  const out: (T | null)[] = [];
  for (let i = 0; i < calls.length; i += 8) {
    const part = calls
      .slice(i, i + 8)
      .map((c, j) => ({ jsonrpc: "2.0", id: i + j, ...c }));
    let res: Response | null = null;
    for (let k = 0; k < 4; k++) {
      res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(part),
      });
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** k));
    }
    if (!res || !res.ok) throw new Error(`RPC ${res?.status ?? "unreachable"}`);
    const body = (await res.json()) as {
      id: number;
      result?: T;
      error?: unknown;
    }[];
    const byId = new Map(body.map((x) => [x.id, x.result ?? null]));
    part.forEach((p) => out.push(byId.get(p.id) ?? null));
  }
  return out;
}

type Sig = { signature: string; err: unknown; blockTime: number | null };
type Tx = {
  blockTime: number | null;
  meta: {
    err: unknown;
    preBalances: number[];
    postBalances: number[];
    loadedAddresses?: { writable: string[]; readonly: string[] };
  } | null;
  transaction: {
    message: {
      accountKeys: string[];
      instructions: {
        programIdIndex: number;
        accounts: number[];
        data: string;
      }[];
    };
  };
};

const b58 = getBase58Encoder();
export function parseTx(
  signature: string,
  tx: Tx,
  programId: string,
): Activity | null {
  if (!tx.meta || tx.meta.err) return null;
  const m = tx.transaction.message;
  const keys = [
    ...m.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  for (const ix of m.instructions) {
    if (keys[ix.programIdIndex] !== programId) continue;
    const tag = b58.encode(ix.data)[0];
    const kind = tag === undefined ? undefined : KIND[tag];
    if (!kind || tag === undefined) continue;
    const at = ix.accounts[VAULT_AT(tag)];
    if (at === undefined) continue;
    const delta =
      BigInt(tx.meta.postBalances[at] ?? 0) -
      BigInt(tx.meta.preBalances[at] ?? 0);
    const abs = delta < 0n ? -delta : delta;
    return {
      signature,
      kind,
      amount: SHOW_AMOUNT[kind] && abs > 0n ? abs : null,
      time: tx.blockTime,
      vault: keys[at]!,
    };
  }
  return null;
}

/**
 * Latest activity of an address (a vault, or the program for the whole protocol). `only` keeps certain types
 * (shared feed: deposits and withdrawals only); it then walks back up to `pages` pages of `scan`.
 */
export async function loadActivity(
  of: Address | string,
  max: number,
  scan: number,
  only?: ActivityKind[],
  pages = 1,
): Promise<Activity[]> {
  const out: Activity[] = [];
  let before: string | undefined;
  for (let page = 0; page < pages && out.length < max; page++) {
    const [sigs] = await batch<Sig[]>([
      {
        method: "getSignaturesForAddress",
        params: [
          of,
          {
            limit: scan,
            commitment: "confirmed",
            ...(before ? { before } : {}),
          },
        ],
      },
    ]);
    if (!sigs || sigs.length === 0) break;
    before = sigs[sigs.length - 1]!.signature;
    const ok = sigs.filter((s) => !s.err);
    for (let i = 0; i < ok.length && out.length < max; i += 8) {
      const part = ok.slice(i, i + 8);
      const txs = await batch<Tx>(
        part.map((s) => ({
          method: "getTransaction",
          params: [
            s.signature,
            {
              encoding: "json",
              maxSupportedTransactionVersion: 0,
              commitment: "confirmed",
            },
          ],
        })),
      );
      txs.forEach((t, j) => {
        const a = t && parseTx(part[j]!.signature, t, CLUSTER.programId);
        if (a && (!only || only.includes(a.kind)) && out.length < max)
          out.push(a);
      });
    }
    if (sigs.length < scan) break;
  }
  return out;
}

/** Link to Solscan (external link: nothing is loaded from a third party). */
const explorerQuery = () =>
  CLUSTER.name === "mainnet"
    ? ""
    : CLUSTER.name === "devnet"
      ? "?cluster=devnet"
      : `?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
export function explorerTx(signature: string): string {
  return `https://solscan.io/tx/${signature}${explorerQuery()}`;
}
export function explorerAccount(address: string): string {
  return `https://solscan.io/account/${address}${explorerQuery()}`;
}

/** Reads on display, then every 60 s; `key` triggers a new read (after an action). */
export function useActivity(
  of: Address | string | null,
  max: number,
  scan: number,
  key: unknown = 0,
  only?: ActivityKind[],
  pages = 1,
) {
  const [items, setItems] = useState<Activity[] | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  /** `max` for which `items` was read: tells, from the render of the click, that a longer read is due. */
  const [forMax, setForMax] = useState(0);
  const seq = useRef(0);
  const load = useCallback(() => {
    if (!of) return;
    const id = ++seq.current;
    setLoading(true);
    loadActivity(of, max, scan, only, pages).then(
      (x) => {
        if (id !== seq.current) return; // a newer read has started
        setItems(x);
        setForMax(max);
        setError(false);
        setLoading(false);
      },
      () => {
        if (id !== seq.current) return;
        setError(true);
        setLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `only` is a constant of the calling module
  }, [of, max, scan, pages]);
  // different address: start from scratch; "Load more" keeps the list displayed during the read
  useEffect(() => setItems(null), [of]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load, key]);
  return { items, error, loading, forMax, reload: load };
}
