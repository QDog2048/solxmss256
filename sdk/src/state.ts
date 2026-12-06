/**
 * Reading of the program's accounts. NOTHING the RPC returns is trusted:
 * owner, size, discriminator, version and PDA address are re-verified
 * before a single value is used.
 */
import { getAddressDecoder, type Address } from "@solana/kit";
import { CONFIG, DISC, LEAVES, PQ_PUBLIC_KEY_LEN, PQREC, PQSIG, VAULT, VERSION, MAX_STAKE_ACCOUNTS, CAPS } from "./constants.ts";
import { at, readU16, readU32, readU64, equalBytes } from "./bytes.ts";
import { addrBytes, configPda, vaultPda } from "./pda.ts";

const dec = getAddressDecoder();
const addrAt = (d: Uint8Array, off: number) => dec.decode(at(d, off, 32));

export interface RawAccount {
  address: Address;
  owner: Address;
  lamports: bigint;
  data: Uint8Array;
}

function header(a: RawAccount, programId: Address, disc: number, len: number) {
  if (a.owner !== programId) throw new Error(`${a.address}: not owned by the vault program`);
  if (a.data.length !== len) throw new Error(`${a.address}: unexpected size ${a.data.length}`);
  if (a.data[0] !== disc) throw new Error(`${a.address}: wrong account type`);
  if (a.data[1] !== VERSION) throw new Error(`${a.address}: unsupported version ${a.data[1]}`);
}

export interface Config {
  admin: Address;
  treasuryDestination: Address;
  createFee: bigint;
  commissionBps: number;
  withdrawFeeBps: number;
  /** Per-vault deposit cap, in lamports. UNLIMITED_DEPOSIT_CAP = unlimited. */
  depositCap: bigint;
}
export async function decodeConfig(a: RawAccount, programId: Address): Promise<Config> {
  header(a, programId, DISC.CONFIG, CONFIG.LEN);
  const [expected] = await configPda(programId);
  if (a.address !== expected) throw new Error("config is not at its PDA");
  const c = {
    admin: addrAt(a.data, CONFIG.ADMIN),
    treasuryDestination: addrAt(a.data, CONFIG.TREASURY_DESTINATION),
    createFee: readU64(a.data, CONFIG.CREATE_FEE),
    commissionBps: readU16(a.data, CONFIG.COMMISSION_BPS),
    withdrawFeeBps: readU16(a.data, CONFIG.WITHDRAW_FEE_BPS),
    depositCap: readU64(a.data, CONFIG.DEPOSIT_CAP),
  };
  // The program rejects values above the caps: a value above them signals a lying RPC.
  if (c.createFee > CAPS.CREATE_FEE || c.commissionBps > CAPS.COMMISSION_BPS || c.withdrawFeeBps > CAPS.WITHDRAW_FEE_BPS) {
    throw new Error("config fees above the program caps");
  }
  return c;
}

export interface StakeSlot {
  index: number;
  generation: number;
  /** Principal at stake time, including the stake account's rent. */
  principal: bigint;
  /** Commission locked at stake time (bps). */
  commissionBps: number;
}
export interface Vault {
  address: Address;
  lamports: bigint;
  status: "open" | "closed";
  /** Original wallet: fixed, it is part of the vault address. */
  owner: Address;
  /** Wallet that signs now (= owner as long as no recovery has completed). */
  authority: Address;
  vaultId: bigint;
  pqKey: Uint8Array;
  nextLeaf: number;
  keyIndex: number;
  nonce: bigint;
  createdSlot: bigint;
  stakes: StakeSlot[];
  nextGeneration: number;
  /** Registered recovery key, or null. */
  recovery: { key: Uint8Array; keyIndex: number; nextLeaf: number } | null;
  /** Number of recovery keys registered so far: the next one is derived with this index + 1. */
  recoveryKeyIndex: number;
  /** Shared counter of the recovery keys: never goes down. */
  recoveryNextLeaf: number;
  /** Key published by a cancelled request and its minimum leaf if it becomes a candidate again. */
  nextKeyMin: { key: Uint8Array; leaf: number };
  /** Pending recovery request, or null. */
  pending: { authority: Address; key: Uint8Array; nextLeaf: number; keyIndex: number; unlockAt: bigint } | null;
}
export async function decodeVault(a: RawAccount, programId: Address): Promise<Vault> {
  header(a, programId, DISC.VAULT, VAULT.LEN);
  const d = a.data;
  const owner = addrAt(d, VAULT.OWNER);
  const vaultId = readU64(d, VAULT.VAULT_ID);
  const [expected, bump] = await vaultPda(programId, owner, vaultId);
  if (a.address !== expected || d[VAULT.BUMP] !== bump) throw new Error("vault is not at the PDA of its owner and id");
  const status = d[VAULT.STATUS];
  if (status !== VAULT.STATUS_OPEN && status !== VAULT.STATUS_CLOSED) throw new Error("unknown vault status");
  const nextLeaf = readU32(d, VAULT.NEXT_LEAF);
  if (nextLeaf > LEAVES) throw new Error("next leaf out of range");
  const mask = d[VAULT.STAKE_MASK]!;
  const stakes: StakeSlot[] = [];
  for (let i = 0; i < MAX_STAKE_ACCOUNTS; i++) {
    if (mask & (1 << i)) {
      stakes.push({
        index: i,
        generation: readU32(d, VAULT.GENS + 4 * i),
        principal: readU64(d, VAULT.PRINCIPALS + 8 * i),
        commissionBps: readU16(d, VAULT.COMMISSIONS + 2 * i),
      });
    }
  }
  const recSet = d[VAULT.REC_SET];
  const pend = d[VAULT.PENDING];
  if ((recSet !== 0 && recSet !== 1) || (pend !== 0 && pend !== 1)) throw new Error("unknown recovery state");
  const recNext = readU32(d, VAULT.REC_NEXT_LEAF);
  const minLeaf = readU32(d, VAULT.NEXT_KEY_MIN_LEAF);
  if (recNext > LEAVES || minLeaf > LEAVES) throw new Error("recovery leaf out of range");
  const keyIndex = readU32(d, VAULT.KEY_INDEX);
  let pending: Vault["pending"] = null;
  if (pend === 1) {
    const unlockAt = readU64(d, VAULT.PENDING_UNLOCK);
    const pKeyIndex = readU32(d, VAULT.PENDING_KEY_INDEX);
    // The program always writes key_index + 1: any other value signals a lying RPC.
    if (pKeyIndex !== keyIndex + 1) throw new Error("inconsistent recovery request");
    pending = {
      authority: addrAt(d, VAULT.PENDING_AUTHORITY),
      key: d.slice(VAULT.PENDING_KEY, VAULT.PENDING_KEY + PQ_PUBLIC_KEY_LEN),
      nextLeaf: readU32(d, VAULT.PENDING_NEXT_LEAF),
      keyIndex: pKeyIndex,
      unlockAt,
    };
  }
  return {
    address: a.address,
    lamports: a.lamports,
    status: status === VAULT.STATUS_OPEN ? "open" : "closed",
    owner,
    authority: addrAt(d, VAULT.AUTHORITY),
    vaultId,
    pqKey: d.slice(VAULT.PQ_KEY, VAULT.PQ_KEY + PQ_PUBLIC_KEY_LEN),
    nextLeaf,
    keyIndex,
    nonce: readU64(d, VAULT.NONCE),
    createdSlot: readU64(d, VAULT.CREATED_SLOT),
    stakes,
    nextGeneration: readU32(d, VAULT.NEXT_GEN),
    recovery: recSet === 1 ? { key: d.slice(VAULT.REC_KEY, VAULT.REC_KEY + PQ_PUBLIC_KEY_LEN), keyIndex: readU32(d, VAULT.REC_KEY_INDEX), nextLeaf: recNext } : null,
    recoveryKeyIndex: readU32(d, VAULT.REC_KEY_INDEX),
    recoveryNextLeaf: recNext,
    nextKeyMin: { key: d.slice(VAULT.NEXT_KEY_MIN_KEY, VAULT.NEXT_KEY_MIN_KEY + PQ_PUBLIC_KEY_LEN), leaf: minLeaf },
    pending,
  };
}

export interface Buffer {
  address: Address;
  vault: Address;
  nonce: bigint;
  /** XMSS leaf of the uploaded signature (first 4 bytes, big-endian). */
  leaf: number;
  /** "sig": written by the vault wallet; "rec": recovery buffer. */
  kind: "sig" | "rec";
  /** Payer, for a recovery buffer (the only one able to close it). */
  payer: Address | null;
}
export function decodeBuffer(a: RawAccount, programId: Address): Buffer {
  const rec = a.data[0] === DISC.PQREC;
  header(a, programId, rec ? DISC.PQREC : DISC.PQSIG, rec ? PQREC.LEN : PQSIG.LEN);
  const headLen = readU16(a.data, PQSIG.HEAD_LEN);
  if (headLen < 4) throw new Error("buffer too short");
  const head = at(a.data, PQSIG.HEAD, 4);
  return {
    address: a.address,
    vault: addrAt(a.data, PQSIG.VAULT),
    nonce: readU64(a.data, PQSIG.NONCE),
    leaf: new DataView(head.buffer, head.byteOffset, 4).getUint32(0, false),
    kind: rec ? "rec" : "sig",
    payer: rec ? addrAt(a.data, PQREC.PAYER) : null,
  };
}

/**
 * "Already revealed" leaves a client can trust: a pqsig buffer is written only by the
 * vault wallet; a pqrec buffer by ANYONE, so only those of `signer` count.
 * A leaf outside the tree is ignored (a poisoned buffer would break everything).
 */
export function trustedLeaves(buffers: Buffer[], signer: Address): number[] {
  return buffers.filter((b) => (b.kind === "sig" || b.payer === signer) && b.leaf < LEAVES).map((b) => b.leaf);
}
/** Minimum leaf of a candidate key at the next index (rotation or recovery). */
export function minLeafFor(v: Vault, key: Uint8Array): number {
  return equalBytes(v.nextKeyMin.key, key) ? v.nextKeyMin.leaf : 0;
}

/** A vault is "ours" only if its key is the one from OUR seed. */
export function vaultKeyMatches(v: Vault, expectedKey: Uint8Array): boolean {
  return equalBytes(v.pqKey, expectedKey);
}
export { addrBytes };

/**
 * State of a native stake account (StakeStateV2, bincode). Used for display
 * only: the stake program remains the sole judge when it is reclaimed.
 */
export type StakePhase = "activating" | "active" | "deactivating" | "inactive" | "missing";
export interface StakeInfo {
  phase: StakePhase;
  lamports: bigint;
  voter: Address | null;
  activationEpoch: bigint | null;
  deactivationEpoch: bigint | null;
}
const U64_MAX = (1n << 64n) - 1n;
export function decodeStakeAccount(a: RawAccount | null, currentEpoch: bigint): StakeInfo {
  if (!a || a.lamports === 0n) return { phase: "missing", lamports: 0n, voter: null, activationEpoch: null, deactivationEpoch: null };
  const d = a.data;
  if (d.length < 196 || readU32(d, 0) !== 2) return { phase: "inactive", lamports: a.lamports, voter: null, activationEpoch: null, deactivationEpoch: null };
  const activationEpoch = readU64(d, 164);
  const deactivationEpoch = readU64(d, 172);
  let phase: StakePhase;
  if (deactivationEpoch === U64_MAX) phase = currentEpoch > activationEpoch ? "active" : "activating";
  // Deactivated in the same epoch as its activation: the stake never counted, the stake program
  // treats it as inactive right away (no cooldown), and it can be reclaimed immediately.
  else if (deactivationEpoch === activationEpoch) phase = "inactive";
  else phase = currentEpoch > deactivationEpoch ? "inactive" : "deactivating";
  return { phase, lamports: a.lamports, voter: addrAt(d, 124), activationEpoch, deactivationEpoch: deactivationEpoch === U64_MAX ? null : deactivationEpoch };
}
