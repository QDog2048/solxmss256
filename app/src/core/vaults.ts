/**
 * Vault data and actions. Every action re-reads the on-chain state right
 * before signing (never a cached state) and goes through the leaf guard.
 */
import { useCallback, useEffect, useState } from "react";
import type { Address } from "@solana/kit";
import {
  IndexedDbLeafStore,
  LeafGuard,
  PqKey,
  prepareAction,
  prepareCreateVault,
  prepareDeposit,
  prepareReclaim,
  prepareRotate,
  prepareSetRecovery,
  prepareStartRecovery,
  prepareCancelRecovery,
  prepareFinishRecovery,
  seedFromMnemonic,
  trustedLeaves,
  equalBytes,
  vaultKeyMatches,
  LAST_ORDINARY_LEAF,
  EXPIRY_SLOTS,
  UNLIMITED_DEPOSIT_CAP,
  type ActionInput,
  type Config,
  type StakeInfo,
  type Step,
  type Vault,
} from "@qv/sdk";
import { CLUSTER, client, rpc } from "./config.ts";
import { currentSeed, useUnlocked } from "./session.ts";

let guard: LeafGuard | null = null;
const leafGuard = () => (guard ??= new LeafGuard(new IndexedDbLeafStore()));

// Deriving a key costs ~350 ms: in-memory cache, cleared on lock along with the seed.
// The cache is tied to THE entered phrase: another phrase (or a lock) empties it, otherwise a
// wrong phrase entered first would stay cached.
const keys = new Map<string, PqKey>();
let keysSeed: Uint8Array | null = null;
function keyFor(v: { address: Address; keyIndex: number }, seed: Uint8Array): PqKey {
  if (keysSeed !== seed) {
    keys.clear();
    keysSeed = seed;
  }
  const id = `${v.address}:${v.keyIndex}`;
  let k = keys.get(id);
  if (!k) {
    k = PqKey.derive(seed, CLUSTER, v.address, v.keyIndex);
    keys.set(id, k);
  }
  return k;
}
function requireSeed(): Uint8Array {
  const s = currentSeed();
  if (!s) {
    keys.clear();
    throw new Error("Enter your 24 words to continue");
  }
  return s;
}

export interface VaultView {
  vault: Vault;
  /** null: phrase not entered; false: the vault key does NOT come from this phrase. */
  verified: boolean | null;
  stakes: (StakeInfo & { index: number; address: Address; principal: bigint; commissionBps: number })[];
  /** Ordinary signatures left before a mandatory rotation (upper bound: local state may have used some). */
  signaturesLeft: number;
}

export function useConfig() {
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([client.config(), loadVaultRent()]).then(([c]) => setConfig(c), (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  return { config, error };
}

export function useVaults(owner: Address | null) {
  const unlocked = useUnlocked();
  const [vaults, setVaults] = useState<VaultView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    if (!owner) {
      setVaults(null);
      return;
    }
    setLoading(true);
    try {
      const [list] = await Promise.all([client.vaultsOf(owner), loadVaultRent()]);
      const seed = currentSeed();
      const out = await Promise.all(
        list.map(async (v): Promise<VaultView> => {
          const st = await client.stakes(v);
          return {
            vault: v,
            verified: seed ? vaultKeyMatches(v, keyFor(v, seed).publicKey) : null,
            stakes: st.map((s) => {
              const slot = v.stakes.find((x) => x.index === s.index)!;
              return { ...s, principal: slot.principal, commissionBps: slot.commissionBps };
            }),
            signaturesLeft: Math.max(0, LAST_ORDINARY_LEAF + 1 - v.nextLeaf),
          };
        }),
      );
      setVaults(out);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [owner, unlocked]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { vaults, error, loading, refresh };
}

export async function walletBalance(a: Address): Promise<bigint> {
  return (await rpc.getBalance(a, { commitment: "confirmed" }).send()).value;
}

export interface Validator {
  vote: Address;
  commission: number;
  activatedStake: bigint;
  /** Recommended list: to be curated before mainnet; locally, the test validator. */
  advised: boolean;
}
export async function validators(): Promise<Validator[]> {
  const { current } = await rpc.getVoteAccounts({ commitment: "confirmed" }).send();
  return current
    .map((v) => ({ vote: v.votePubkey, commission: v.commission, activatedStake: BigInt(v.activatedStake), advised: v.commission <= 10 }))
    .sort((a, b) => (a.activatedStake > b.activatedStake ? -1 : 1));
}

/**
 * Stake details. Read when the panel opens: current epoch
 * and validator commission. No made-up figures: the annual yield comes from the rewards
 * actually received by THIS stake, so it only exists after the first one.
 */
export interface StakeContext {
  epoch: bigint;
  slotIndex: bigint;
  slotsInEpoch: bigint;
  /** Validator commission (%), null if it no longer votes. */
  validatorCommission: number | null;
  /** Rent of a stake account (200 bytes): included in the principal, it earns nothing and returns to the vault. */
  stakeRent: bigint;
}
let votes: { at: number; list: Map<string, number> } | null = null;
export async function stakeContext(voter: Address | null): Promise<StakeContext> {
  const [info, rent, list] = await Promise.all([
    rpc.getEpochInfo({ commitment: "confirmed" }).send(),
    rpc.getMinimumBalanceForRentExemption(200n).send(),
    votes && Date.now() - votes.at < 300_000
      ? Promise.resolve(votes.list)
      : rpc.getVoteAccounts({ commitment: "confirmed" }).send().then(({ current }) => {
          votes = { at: Date.now(), list: new Map(current.map((v) => [v.votePubkey as string, v.commission])) };
          return votes.list;
        }),
  ]);
  return {
    epoch: BigInt(info.epoch),
    slotIndex: BigInt(info.slotIndex),
    slotsInEpoch: BigInt(info.slotsInEpoch),
    validatorCommission: voter ? (list.get(voter) ?? null) : null,
    stakeRent: BigInt(rent),
  };
}
/** Average slot duration: about 400 ms on Solana; only used for estimates shown with "≈". */
export const SLOT_SECONDS = 0.4;
/**
 * Epochs during which the stake earned: active from the epoch after activation,
 * reward paid at the start of the following epoch. Until deactivation, if any.
 */
export function earningEpochs(activation: bigint | null, deactivation: bigint | null, epoch: bigint): number {
  if (activation === null) return 0;
  const end = deactivation !== null && deactivation < epoch ? deactivation : epoch;
  return Math.max(0, Number(end - activation - 1n));
}
/** Compounded annual yield from an actual gain over n epochs (null if nothing to measure). */
export function annualRate(gain: bigint, base: bigint, epochs: number, slotsInEpoch: bigint): number | null {
  // shortened epochs of a test validator: extrapolating over a year makes no sense
  if (epochs <= 0 || base <= 0n || gain <= 0n || slotsInEpoch < 100_000n) return null;
  const perEpoch = Number(gain) / Number(base) / epochs;
  const epochsPerYear = (365.25 * 86400) / (Number(slotsInEpoch) * SLOT_SECONDS);
  return Math.pow(1 + perEpoch, epochsPerYear) - 1;
}

// ------------------------------------------------------------------ flow preparation
/**
 * Fresh state before signing. `signer`: the wallet that will pay for the buffers. Only its own pqrec
 * buffer leaves count; a third party's buffers could be poisoned.
 * Defaults to the wallet that controls the vault.
 */
async function fresh(vault: Address, signer?: Address) {
  const [v, config, slot, buffers] = await Promise.all([client.vault(vault), client.config(), client.slot(), client.buffers(vault)]);
  if (!v) throw new Error("This vault no longer exists");
  return { v, config, slot, bufferLeaves: trustedLeaves(buffers, signer ?? v.authority) };
}

export const plan = {
  /** New vault: next id for this wallet. */
  async create(owner: Address): Promise<{ steps: Step[]; vault: Address }> {
    const seed = requireSeed();
    // Id read from the ORIGINAL wallet: a vault rescued by another wallet keeps its own.
    const vaultId = await client.nextVaultId(owner);
    const [config, slot] = await Promise.all([client.config(), client.slot()]);
    const p = await prepareCreateVault({ cluster: CLUSTER, owner, vaultId, seed, guard: leafGuard(), currentSlot: slot, config, bufferLeaves: [] });
    const buffers = await client.buffers(p.vault);
    if (buffers.length && !p.resent) {
      // earlier attempt on another device: start over, taking the revealed leaves into account
      const again = await prepareCreateVault({ cluster: CLUSTER, owner, vaultId, seed, guard: leafGuard(), currentSlot: slot, config, bufferLeaves: trustedLeaves(buffers, owner) });
      return { steps: again.steps, vault: again.vault };
    }
    return { steps: p.steps, vault: p.vault };
  },
  async deposit(from: Address, vault: Address, amount: bigint): Promise<Step[]> {
    return [await prepareDeposit(CLUSTER, from, vault, amount)];
  },
  /**
   * Protected action. If the same action was interrupted (same vault, same nonce,
   * not expired), reuse its expiry: the digest is identical, so the
   * same leaf and the same signature are sent again.
   */
  async action(vault: Address, action: ActionInput): Promise<Step[]> {
    const seed = requireSeed();
    const { v, config, slot, bufferLeaves } = await fresh(vault);
    const prev = readPending(vault);
    const same = prev && prev.nonce === v.nonce && prev.expirySlot > slot && encodeInput(prev.input) === encodeInput(action);
    const expirySlot = same ? prev.expirySlot : slot + EXPIRY_SLOTS;
    const p = await prepareAction({ cluster: CLUSTER, vault: v, key: keyFor(v, seed), guard: leafGuard(), action, currentSlot: expirySlot - EXPIRY_SLOTS, config, bufferLeaves });
    writePending(vault, { input: action, nonce: v.nonce, expirySlot });
    return p.steps;
  },
  async rotate(vault: Address): Promise<Step[]> {
    const seed = requireSeed();
    const { v, slot, bufferLeaves } = await fresh(vault);
    const p = await prepareRotate({ cluster: CLUSTER, vault: v, oldKey: keyFor(v, seed), seed, guard: leafGuard(), currentSlot: slot, bufferLeaves });
    return p.steps;
  },
  /** Adds (or replaces) the rescue phrase; null = remove it. Wallet + 24 words. */
  async setRescue(vault: Address, rescuePhrase: string | null): Promise<Step[]> {
    const seed = requireSeed();
    const { v, slot, bufferLeaves } = await fresh(vault);
    const rescueSeed = rescuePhrase ? seedFromMnemonic(rescuePhrase) : null;
    try {
      const p = await prepareSetRecovery({ cluster: CLUSTER, vault: v, key: keyFor(v, seed), rescueSeed, guard: leafGuard(), currentSlot: slot, bufferLeaves });
      return p.steps;
    } finally {
      rescueSeed?.fill(0);
    }
  },
  /** Cancels a request with the 24 words alone; `payer` = the connected wallet, whichever it is. */
  async cancelRescue(vault: Address, payer: Address): Promise<Step[]> {
    const seed = requireSeed();
    const { v, slot, bufferLeaves } = await fresh(vault, payer);
    const p = await prepareCancelRecovery({ cluster: CLUSTER, vault: v, key: keyFor(v, seed), payer, guard: leafGuard(), currentSlot: slot, bufferLeaves });
    return p.steps;
  },
  /** Rescue request: rescue phrase + NEW 24 words, for the connected wallet. */
  async startRescue(vault: Address, rescuePhrase: string, newPhrase: string, newAuthority: Address): Promise<Step[]> {
    const { v, slot, bufferLeaves } = await fresh(vault, newAuthority);
    const rescueSeed = seedFromMnemonic(rescuePhrase);
    const newSeed = seedFromMnemonic(newPhrase);
    try {
      const p = await prepareStartRecovery({ cluster: CLUSTER, vault: v, rescueSeed, newSeed, newAuthority, guard: leafGuard(), currentSlot: slot, bufferLeaves });
      return p.steps;
    } finally {
      rescueSeed.fill(0);
      newSeed.fill(0);
    }
  },
  /** Rescue completion: permissionless, once 7 days have passed on the cluster clock. */
  async finishRescue(vault: Address): Promise<Step[]> {
    const [v, now] = await Promise.all([client.vault(vault), client.unixTime()]);
    if (!v) throw new Error("This vault no longer exists");
    return [await prepareFinishRecovery(CLUSTER, v, now)];
  },
  async reclaim(vault: Address, index: number): Promise<Step[]> {
    const { v } = await fresh(vault);
    return [await prepareReclaim(CLUSTER, v, index)];
  },
};

// ------------------------------------------------------------------ interrupted action
// Parameters of the last prepared action (not a secret) so it can be resent unchanged.
interface Pending {
  input: ActionInput;
  nonce: bigint;
  expirySlot: bigint;
}
const PKEY = (vault: Address) => `qv:pending:${CLUSTER.name}:${vault}`;
const encodeInput = (i: ActionInput) => JSON.stringify(i, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
function readPending(vault: Address): Pending | null {
  try {
    const raw = localStorage.getItem(PKEY(vault));
    if (!raw) return null;
    return JSON.parse(raw, (_, x) => (typeof x === "string" && /^\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x)) as Pending;
  } catch {
    return null;
  }
}
function writePending(vault: Address, p: Pending) {
  localStorage.setItem(PKEY(vault), encodeInput(p as never));
}
/** Call after a success, or when the user abandons the interrupted action. */
export function clearPending(vault: Address) {
  localStorage.removeItem(PKEY(vault));
}
/**
 * Interrupted action that can still be resent unchanged: its signature was
 * posted (on-chain buffer), the vault has not advanced, and it has not expired.
 */
export async function interruptedAction(view: VaultView): Promise<ActionInput | null> {
  const p = readPending(view.vault.address);
  if (!p || p.nonce !== view.vault.nonce) return null;
  const [slot, buffers] = await Promise.all([client.slot(), client.buffers(view.vault.address)]);
  if (p.expirySlot <= slot || !buffers.some((b) => b.nonce === view.vault.nonce)) return null;
  return p.input;
}

/**
 * Minimum rent of a vault (448 bytes): it stays in the account, only the rest can be withdrawn.
 * It depends on the network (devnet and mainnet lowered the rent): read over RPC by loadVaultRent().
 * Initial value = old rate, higher than the real one: before the read, "withdrawable" is underestimated,
 * never overestimated (a "Max" cannot exceed what the program accepts, it reads the Rent sysvar itself).
 */
export let VAULT_RENT_LAMPORTS = 4_009_920n;
const VAULT_LEN = 448n;
let rentLoad: Promise<void> | null = null;
export function loadVaultRent(): Promise<void> {
  rentLoad ??= rpc
    .getMinimumBalanceForRentExemption(VAULT_LEN)
    .send()
    .then((r) => {
      VAULT_RENT_LAMPORTS = BigInt(r);
    })
    .catch(() => {
      rentLoad = null; // keep the high value, retry on the next load
    });
  return rentLoad;
}
/**
 * Room left under the per-vault deposit cap, counted like the program does: balance minus rent
 * + staked capital. null = unlimited. The program remains the sole judge: this only warns before signing.
 */
export function depositRoom(view: VaultView, config: Config): bigint | null {
  if (config.depositCap === UNLIMITED_DEPOSIT_CAP) return null;
  const staked = view.vault.stakes.reduce((s, x) => s + x.principal, 0n);
  const used = withdrawable(view.vault) + staked;
  return config.depositCap > used ? config.depositCap - used : 0n;
}
export const withdrawable = (v: Vault) => (v.lamports > VAULT_RENT_LAMPORTS ? v.lamports - VAULT_RENT_LAMPORTS : 0n);

// ------------------------------------------------------------------ rescue
/** Vault to rescue, read at its address (the requester does not have the original wallet). */
export async function lookupVault(a: Address): Promise<Vault | null> {
  try {
    return await client.vault(a);
  } catch {
    return null;
  }
}
/** Pending rescue requests in favor of this wallet. */
export function useRescues(owner: Address | null) {
  const [list, setList] = useState<Vault[]>([]);
  const [now, setNow] = useState<bigint | null>(null);
  const refresh = useCallback(async () => {
    if (!owner) return setList([]);
    try {
      const [l, t] = await Promise.all([client.rescuesFor(owner), client.unixTime()]);
      setList(l);
      setNow(t);
    } catch {
      /* read only, retry on the next refresh */
    }
  }, [owner]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  return { list, now, refresh };
}
/** Does the entered rescue phrase match the registered rescue key? (~350 ms) */
export function rescuePhraseMatches(v: Vault, phrase: string): boolean {
  if (!v.recovery) return false;
  const s = seedFromMnemonic(phrase);
  try {
    return equalBytes(PqKey.derive(s, CLUSTER, v.address, v.recovery.keyIndex, "recovery").publicKey, v.recovery.key);
  } finally {
    s.fill(0);
  }
}
export async function clusterTime(): Promise<bigint> {
  return client.unixTime();
}
