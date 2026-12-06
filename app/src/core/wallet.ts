/**
 * Solana wallet connection via Wallet Standard (Phantom, Solflare, Backpack…).
 * The wallet only signs v0 transactions (Phantom and Ledger reject v1):
 * all our steps are v0, signed in ONE single prompt.
 */
import { useSyncExternalStore } from "react";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { StandardConnect, StandardDisconnect, type StandardConnectFeature, type StandardDisconnectFeature } from "@wallet-standard/features";
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { address, type Address } from "@solana/kit";
import { CHAIN } from "./config.ts";

export interface WalletState {
  wallets: readonly Wallet[];
  wallet: Wallet | null;
  account: WalletAccount | null;
  owner: Address | null;
  connecting: boolean;
  error: string | null;
}
const LAST = "qv:last-wallet"; // wallet name only: not a secret

let state: WalletState = { wallets: [], wallet: null, account: null, owner: null, connecting: false, error: null };
const listeners = new Set<() => void>();
const set = (s: Partial<WalletState>) => {
  state = { ...state, ...s };
  listeners.forEach((l) => l());
};

function compatible(w: Wallet): boolean {
  const f = w.features as Partial<SolanaSignTransactionFeature & StandardConnectFeature>;
  const sign = f[SolanaSignTransaction];
  return !!f[StandardConnect] && !!sign && sign.supportedTransactionVersions.includes(0) && w.chains.some((c) => c === CHAIN || c.startsWith("solana:"));
}

let started = false;
export function startWalletDiscovery() {
  if (started || typeof window === "undefined") return;
  started = true;
  const api = getWallets();
  const refresh = () => set({ wallets: api.get().filter(compatible) });
  api.on("register", refresh);
  api.on("unregister", refresh);
  refresh();
  const last = localStorage.getItem(LAST);
  const w = last && state.wallets.find((x) => x.name === last);
  if (w) void connect(w, true);
}

export async function connect(w: Wallet, silent = false) {
  set({ connecting: true, error: null });
  try {
    const { accounts } = await (w.features as StandardConnectFeature)[StandardConnect].connect({ silent });
    const account = accounts[0];
    if (!account) {
      set({ connecting: false });
      return;
    }
    localStorage.setItem(LAST, w.name);
    set({ wallet: w, account, owner: address(account.address), connecting: false });
  } catch (e) {
    set({ connecting: false, error: silent ? null : e instanceof Error ? e.message : "The wallet refused the connection" });
  }
}
export async function disconnect() {
  const w = state.wallet;
  localStorage.removeItem(LAST);
  set({ wallet: null, account: null, owner: null });
  await (w?.features as Partial<StandardDisconnectFeature> | undefined)?.[StandardDisconnect]?.disconnect();
}

/** Has every transaction of a flow signed at once. */
export async function signAll(txs: Uint8Array[]): Promise<Uint8Array[]> {
  const { wallet, account } = state;
  if (!wallet || !account) throw new Error("Connect a wallet first");
  const f = (wallet.features as SolanaSignTransactionFeature)[SolanaSignTransaction];
  const out = await f.signTransaction(...txs.map((transaction) => ({ account, transaction, chain: CHAIN })));
  if (out.length !== txs.length) throw new Error("The wallet did not sign every transaction");
  return out.map((o) => o.signedTransaction);
}

const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export function useWallet(): WalletState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
