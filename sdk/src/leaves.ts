/**
 * XMSS leaf guard: THE most delicate part of the project.
 * A leaf that signs two different messages allows a signature to be
 * forged. Rules enforced here:
 *  1. The leaf is reserved and WRITTEN TO STORAGE before signing.
 *  2. An already reserved leaf only re-signs the SAME digest (identical
 *     resend: the deterministic salt yields the same signature).
 *  3. New leaf = max(on-chain leaf, last local + 1,
 *     highest leaf seen in an on-chain buffer + 1).
 *  4. Without local state (other device, restore) for a key that may have
 *     signed elsewhere, RESTORE_SKIP extra leaves are skipped.
 *  5. Ordinary actions stop at leaf 247; 248-255 are
 *     reserved for rotation.
 */
import { LAST_ORDINARY_LEAF, LEAVES } from "./constants.ts";
import { hex } from "./bytes.ts";
import type { PqKey } from "./keys.ts";

export const RESTORE_SKIP = 16;

export interface PendingSignature {
  leaf: number;
  digest: string;
  nonce: string;
  expirySlot: string;
}
export interface LeafRecord {
  /** Highest leaf ever reserved by this device. */
  lastUsed: number;
  pending?: PendingSignature;
}
export interface LeafStore {
  get(key: string): Promise<LeafRecord | undefined>;
  /** Atomic read-modify-write (one storage transaction). */
  update<T>(key: string, fn: (r: LeafRecord | undefined) => { record: LeafRecord; result: T }): Promise<T>;
}

export class MemoryLeafStore implements LeafStore {
  private m = new Map<string, LeafRecord>();
  async get(key: string) {
    const r = this.m.get(key);
    return r && structuredClone(r);
  }
  async update<T>(key: string, fn: (r: LeafRecord | undefined) => { record: LeafRecord; result: T }) {
    const { record, result } = fn(this.m.has(key) ? structuredClone(this.m.get(key)!) : undefined);
    this.m.set(key, structuredClone(record));
    return result;
  }
}

/** Browser storage. IndexedDB transactions on the same store are serialized, across tabs too. */
export class IndexedDbLeafStore implements LeafStore {
  private db: Promise<IDBDatabase>;
  constructor(name = "quantum-vault") {
    this.db = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("leaves");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async get(key: string) {
    const db = await this.db;
    return new Promise<LeafRecord | undefined>((resolve, reject) => {
      const r = db.transaction("leaves").objectStore("leaves").get(key);
      r.onsuccess = () => resolve(r.result as LeafRecord | undefined);
      r.onerror = () => reject(r.error);
    });
  }
  async update<T>(key: string, fn: (r: LeafRecord | undefined) => { record: LeafRecord; result: T }) {
    const db = await this.db;
    return new Promise<T>((resolve, reject) => {
      // "strict": the promise resolves only once the write is on disk.
      const tx = db.transaction("leaves", "readwrite", { durability: "strict" });
      const store = tx.objectStore("leaves");
      let result: T;
      const g = store.get(key);
      g.onsuccess = () => {
        try {
          const out = fn(g.result as LeafRecord | undefined);
          result = out.result;
          store.put(out.record, key);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("leaf reservation aborted"));
    });
  }
}

/** What the chain says about the leaves (read and verified just before signing). */
export interface OnchainLeaves {
  /** The vault's next_leaf (0 if the vault does not exist yet or for a new key). */
  nextLeaf: number;
  /**
   * Could this key have signed elsewhere without leaving a visible buffer?
   * True for a vault's active key and for the new key of a rotation
   * (a stale buffer may have been closed). False for creation: a creation
   * buffer cannot be closed while the vault does not exist.
   */
  restoreSkip: boolean;
  /** Leaves read from this vault's on-chain buffers that are still open. */
  bufferLeaves: number[];
}

export class LeafExhaustedError extends Error {}

export class LeafGuard {
  private readonly store: LeafStore;
  constructor(store: LeafStore) {
    this.store = store;
  }
  static keyOf(k: PqKey) {
    // Main key: original format. Recovery key: separate counter.
    // + start of the public key: two different keys at the same index (rotation from the
    // 24 words, or new phrase of a recovery) never share the same counter.
    const base = `${k.cluster.name}:${k.cluster.programId}:${k.vault}:${k.keyIndex}:${hex(k.publicKey.subarray(0, 8))}`;
    return k.purpose === "recovery" ? `${base}:recovery` : base;
  }
  async record(k: PqKey) {
    return this.store.get(LeafGuard.keyOf(k));
  }
  /**
   * Reserves a leaf for `digest` (written before returning), then signs.
   * `rotation`: the leaf may enter the 248-255 reserve.
   */
  async sign(
    k: PqKey,
    onchain: OnchainLeaves,
    digest: Uint8Array,
    meta: { nonce: bigint; expirySlot: bigint; rotation?: boolean },
  ): Promise<{ leaf: number; signature: Uint8Array; resent: boolean }> {
    const d = hex(digest);
    const max = meta.rotation ? LEAVES - 1 : LAST_ORDINARY_LEAF;
    const { leaf, resent } = await this.store.update(LeafGuard.keyOf(k), (r) => {
      if (r?.pending && r.pending.digest === d) {
        if (r.pending.leaf < onchain.nextLeaf) throw new Error("This signature was already used on-chain");
        return { record: r, result: { leaf: r.pending.leaf, resent: true } };
      }
      let leaf = Math.max(onchain.nextLeaf, (r?.lastUsed ?? -1) + 1, ...onchain.bufferLeaves.map((l) => l + 1));
      if (!r && onchain.restoreSkip) leaf = Math.max(leaf, onchain.nextLeaf + RESTORE_SKIP);
      if (leaf > max) {
        throw new LeafExhaustedError(meta.rotation ? "This key has no signatures left" : "This key is almost used up: rotate it to keep using the vault");
      }
      const pending = { leaf, digest: d, nonce: meta.nonce.toString(), expirySlot: meta.expirySlot.toString() };
      return { record: { lastUsed: Math.max(leaf, r?.lastUsed ?? -1), pending }, result: { leaf, resent: false } };
    });
    return { leaf, signature: k.signRaw(leaf, digest), resent };
  }
  /** Call when a leaf was revealed elsewhere (buffer read on-chain before closing it). */
  async markSeen(k: PqKey, leaf: number) {
    await this.store.update(LeafGuard.keyOf(k), (r) => ({
      record: { ...r, lastUsed: Math.max(leaf, r?.lastUsed ?? -1) },
      result: undefined,
    }));
  }
  /** The pending action was executed (on-chain nonce moved past it) or abandoned. */
  async clearPending(k: PqKey) {
    await this.store.update(LeafGuard.keyOf(k), (r) => ({
      record: { lastUsed: r?.lastUsed ?? -1 },
      result: undefined,
    }));
  }
  /** Ordinary signatures remaining for this key. */
  static remaining(lastUsed: number, nextLeaf: number) {
    return Math.max(0, LAST_ORDINARY_LEAF + 1 - Math.max(nextLeaf, lastUsed + 1));
  }
}
