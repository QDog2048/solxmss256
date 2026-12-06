/**
 * Complete flows, offline: from an ALREADY verified on-chain state
 * (client.ts), they reserve the leaf, sign post-quantum and return
 * the transactions for the wallet to sign, in order.
 */
import type { Address, Instruction } from "@solana/kit";
import { MAX_STAKE_ACCOUNTS, MIN_DELEGATION_LAMPORTS, TAG, type Cluster } from "./constants.ts";
import { digest, type Header } from "./digest.ts";
import { equalBytes } from "./bytes.ts";
import * as I from "./instructions.ts";
import { bufferPda, configPda, recBufferPda, stakePda, treasuryPda, vaultPda } from "./pda.ts";
import { PqKey } from "./keys.ts";
import type { LeafGuard } from "./leaves.ts";
import { minLeafFor, type Config, type Vault } from "./state.ts";

/** Validity of a signed action: about one hour of slots. */
export const EXPIRY_SLOTS = 9_000n;
export const CU = { write: 40_000, create: 120_000, action: 150_000, stake: 200_000, rotate: 250_000 } as const;

export interface Step {
  label: "write signature" | "write new key proof" | "write rescue proof" | "execute";
  instructions: Instruction[];
}
export type ActionInput =
  | { kind: "withdraw"; amount: bigint; destination: Address }
  | { kind: "close"; destination: Address }
  | { kind: "stake"; amount: bigint; vote: Address; index?: number }
  | { kind: "deactivate"; index: number };

export interface Prepared {
  steps: Step[];
  digest: Uint8Array;
  leaf: number;
  /** True if an already-made signature is resent unchanged (same leaf). */
  resent: boolean;
  header: Header;
}

export async function programPdas(programId: Address): Promise<I.Pdas> {
  const [[config], [treasury]] = await Promise.all([configPda(programId), treasuryPda(programId)]);
  return { programId, config, treasury };
}
const budget = (units: number, price: bigint) => (price > 0n ? [I.computeUnitLimit(units), I.computeUnitPrice(price)] : [I.computeUnitLimit(units)]);

export function feeOf(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps)) / 10_000n;
}

// ---------------------------------------------------------------- creation
export async function prepareCreateVault(a: {
  cluster: Cluster;
  owner: Address;
  vaultId: bigint;
  seed: Uint8Array;
  guard: LeafGuard;
  currentSlot: bigint;
  config: Config;
  /** Leaves of the creation buffers already uploaded for this vault (client.buffers). */
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared & { vault: Address; key: PqKey }> {
  const p = await programPdas(a.cluster.programId);
  const [vault] = await vaultPda(a.cluster.programId, a.owner, a.vaultId);
  const key = PqKey.derive(a.seed, a.cluster, vault, 0);
  const header = { nonce: 0n, expirySlot: a.currentSlot + EXPIRY_SLOTS, maxFeeBps: 0 };
  const d = digest(a.cluster, vault, TAG.CREATE_VAULT, header, key.publicKey);
  const s = await a.guard.sign(key, { nextLeaf: 0, restoreSkip: false, bufferLeaves: a.bufferLeaves }, d, header);
  const { head, tail } = I.splitSignature(s.signature);
  const [buffer] = await bufferPda(a.cluster.programId, vault, 0n, head);
  const price = a.priorityMicroLamports ?? 0n;
  return {
    vault,
    key,
    digest: d,
    leaf: s.leaf,
    resent: s.resent,
    header,
    steps: [
      { label: "write new key proof", instructions: [...budget(CU.write, price), I.writePqSigNew(p, a.owner, vault, buffer, a.vaultId, head)] },
      {
        label: "execute",
        instructions: [
          ...budget(CU.create, price),
          I.createVault(p, { owner: a.owner, vault, buffer, vaultId: a.vaultId, pqKey: key.publicKey, maxCreateFee: a.config.createFee, expirySlot: header.expirySlot, tail }),
        ],
      },
    ],
  };
}

function checkKey(v: Vault, key: PqKey) {
  if (key.vault !== v.address || key.keyIndex !== v.keyIndex || !equalBytes(key.publicKey, v.pqKey)) {
    throw new Error("This recovery phrase does not control this vault");
  }
}

// ---------------------------------------------------------------- actions
export async function prepareAction(a: {
  cluster: Cluster;
  vault: Vault;
  key: PqKey;
  guard: LeafGuard;
  action: ActionInput;
  currentSlot: bigint;
  config: Config;
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared & { stakeAccount?: Address; stakeIndex?: number }> {
  const { vault: v, cluster: c } = a;
  checkKey(v, a.key);
  const p = await programPdas(c.programId);
  const expirySlot = a.currentSlot + EXPIRY_SLOTS;
  let action: typeof TAG.WITHDRAW | typeof TAG.CLOSE_VAULT | typeof TAG.STAKE | typeof TAG.DEACTIVATE;
  let params: Uint8Array;
  let maxFeeBps = 0;
  let dest: Address | undefined;
  let stakeAccount: Address | undefined;
  let vote: Address | undefined;
  let stakeIndex: number | undefined;
  let units: number = CU.action;
  switch (a.action.kind) {
    case "withdraw":
      if (a.action.amount <= 0n) throw new Error("Enter an amount above zero");
      action = TAG.WITHDRAW;
      maxFeeBps = a.config.withdrawFeeBps;
      dest = a.action.destination;
      params = I.params.withdraw(a.action.amount, dest);
      break;
    case "close":
      if (v.stakes.length > 0) throw new Error("Unstake everything before closing the vault");
      action = TAG.CLOSE_VAULT;
      maxFeeBps = a.config.withdrawFeeBps;
      dest = a.action.destination;
      params = I.params.close(dest);
      break;
    case "stake": {
      if (v.status !== "open") throw new Error("This vault is closed");
      if (a.action.amount < MIN_DELEGATION_LAMPORTS) throw new Error("Staking needs at least 1 SOL");
      const used = new Set(v.stakes.map((s) => s.index));
      const index = a.action.index ?? [...Array(MAX_STAKE_ACCOUNTS).keys()].find((i) => !used.has(i));
      if (index === undefined) throw new Error("All 8 stake slots are in use");
      if (used.has(index)) throw new Error("This stake slot is in use");
      action = TAG.STAKE;
      maxFeeBps = a.config.commissionBps;
      vote = a.action.vote;
      stakeIndex = index;
      [stakeAccount] = await stakePda(c.programId, v.address, v.nextGeneration);
      params = I.params.stake(index, a.action.amount, vote);
      units = CU.stake;
      break;
    }
    case "deactivate": {
      const index = a.action.index;
      const slot = v.stakes.find((s) => s.index === index);
      if (!slot) throw new Error("No stake in this slot");
      action = TAG.DEACTIVATE;
      stakeIndex = slot.index;
      [stakeAccount] = await stakePda(c.programId, v.address, slot.generation);
      params = I.params.deactivate(slot.index);
      break;
    }
  }
  const header = { nonce: v.nonce, expirySlot, maxFeeBps };
  const d = digest(c, v.address, action, header, params);
  const s = await a.guard.sign(a.key, { nextLeaf: v.nextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, header);
  const { head, tail } = I.splitSignature(s.signature);
  const [buffer] = await bufferPda(c.programId, v.address, v.nonce, head);
  const price = a.priorityMicroLamports ?? 0n;
  return {
    digest: d,
    leaf: s.leaf,
    resent: s.resent,
    header,
    stakeAccount,
    stakeIndex,
    steps: [
      { label: "write signature", instructions: [...budget(CU.write, price), I.writePqSig(p, v.authority, v.address, buffer, v.nonce, head)] },
      {
        label: "execute",
        instructions: [
          ...budget(units, price),
          I.execAction(p, action, { owner: v.authority, vault: v.address, buffer, header, params, tail, dest, stakeAccount, vote }),
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------- rotation
export async function prepareRotate(a: {
  cluster: Cluster;
  vault: Vault;
  oldKey: PqKey;
  seed: Uint8Array;
  guard: LeafGuard;
  currentSlot: bigint;
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared & { newKey: PqKey }> {
  const { vault: v, cluster: c } = a;
  checkKey(v, a.oldKey);
  if (v.pending) throw new Error("Cancel the pending rescue request before rotating the key");
  const p = await programPdas(c.programId);
  const newKey = PqKey.derive(a.seed, c, v.address, v.keyIndex + 1);
  const header = { nonce: v.nonce, expirySlot: a.currentSlot + EXPIRY_SLOTS, maxFeeBps: 0 };
  const d = digest(c, v.address, TAG.ROTATE_KEY, header, newKey.publicKey);
  const old = await a.guard.sign(a.oldKey, { nextLeaf: v.nextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, { ...header, rotation: true });
  // Buffers do not say which key signed: the new key relies on its local state, and skips RESTORE_SKIP without state.
  // minLeafFor: leaves of this key already published by a cancelled recovery request.
  const fresh = await a.guard.sign(newKey, { nextLeaf: minLeafFor(v, newKey.publicKey), restoreSkip: true, bufferLeaves: [] }, d, header);
  const o = I.splitSignature(old.signature);
  const n = I.splitSignature(fresh.signature);
  const [[oldBuffer], [newBuffer]] = await Promise.all([bufferPda(c.programId, v.address, v.nonce, o.head), bufferPda(c.programId, v.address, v.nonce, n.head)]);
  const price = a.priorityMicroLamports ?? 0n;
  return {
    newKey,
    digest: d,
    leaf: old.leaf,
    resent: old.resent && fresh.resent,
    header,
    steps: [
      { label: "write signature", instructions: [...budget(CU.write, price), I.writePqSig(p, v.authority, v.address, oldBuffer, v.nonce, o.head)] },
      { label: "write new key proof", instructions: [...budget(CU.write, price), I.writePqSig(p, v.authority, v.address, newBuffer, v.nonce, n.head)] },
      {
        label: "execute",
        instructions: [
          ...budget(CU.rotate, price),
          I.rotateKey(p, { owner: v.authority, vault: v.address, oldBuffer, newBuffer, header, newKey: newKey.publicKey, oldTail: o.tail, newTail: n.tail }),
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------- without PQ signature
export async function prepareDeposit(c: Cluster, from: Address, vault: Address, amount: bigint): Promise<Step> {
  if (amount <= 0n) throw new Error("Enter an amount above zero");
  return { label: "execute", instructions: [I.deposit(await programPdas(c.programId), from, vault, amount)] };
}
export async function prepareReclaim(c: Cluster, v: Vault, index: number): Promise<Step> {
  const slot = v.stakes.find((s) => s.index === index);
  if (!slot) throw new Error("No stake in this slot");
  const [stakeAccount] = await stakePda(c.programId, v.address, slot.generation);
  return { label: "execute", instructions: [I.reclaimStake(await programPdas(c.programId), v.address, stakeAccount, index)] };
}

// ---------------------------------------------------------------- recovery
/**
 * Adds, replaces or removes the rescue key. The two usual factors
 * (wallet + 24 words) authorize; the new rescue key signs the same
 * message to prove it works.
 * `rescueSeed` null = remove the rescue key.
 */
export async function prepareSetRecovery(a: {
  cluster: Cluster;
  vault: Vault;
  key: PqKey;
  rescueSeed: Uint8Array | null;
  guard: LeafGuard;
  currentSlot: bigint;
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared & { rescueKey: PqKey | null }> {
  const { vault: v, cluster: c } = a;
  checkKey(v, a.key);
  if (v.status !== "open") throw new Error("This vault is closed");
  if (v.pending) throw new Error("Cancel the pending rescue request first");
  if (!a.rescueSeed && !v.recovery) throw new Error("This vault has no rescue phrase");
  const p = await programPdas(c.programId);
  const rescueKey = a.rescueSeed ? PqKey.derive(a.rescueSeed, c, v.address, v.recoveryKeyIndex + 1, "recovery") : null;
  const header = { nonce: v.nonce, expirySlot: a.currentSlot + EXPIRY_SLOTS, maxFeeBps: 0 };
  const recParams = I.params.setRecovery(rescueKey?.publicKey ?? null);
  const d = digest(c, v.address, TAG.SET_RECOVERY, header, recParams);
  const main = await a.guard.sign(a.key, { nextLeaf: v.nextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, header);
  const m = I.splitSignature(main.signature);
  const [mainBuffer] = await bufferPda(c.programId, v.address, v.nonce, m.head);
  const price = a.priorityMicroLamports ?? 0n;
  const steps: Step[] = [{ label: "write signature", instructions: [...budget(CU.write, price), I.writePqSig(p, v.authority, v.address, mainBuffer, v.nonce, m.head)] }];
  let resent = main.resent;
  let recBuffer: Address | undefined;
  let recTail: Uint8Array | undefined;
  if (rescueKey) {
    // Shared counter of the recovery keys (it never goes down); safety skip without local state.
    const proof = await a.guard.sign(rescueKey, { nextLeaf: v.recoveryNextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, { ...header, rotation: true });
    const r = I.splitSignature(proof.signature);
    [recBuffer] = await bufferPda(c.programId, v.address, v.nonce, r.head);
    recTail = r.tail;
    resent = resent && proof.resent;
    steps.push({ label: "write rescue proof", instructions: [...budget(CU.write, price), I.writePqSig(p, v.authority, v.address, recBuffer, v.nonce, r.head)] });
  }
  steps.push({
    label: "execute",
    instructions: [
      ...budget(CU.rotate, price),
      I.setRecovery(p, { authority: v.authority, vault: v.address, mainBuffer, header, recKey: rescueKey?.publicKey ?? null, mainTail: m.tail, recBuffer, recTail }),
    ],
  });
  return { rescueKey, digest: d, leaf: main.leaf, resent, header, steps };
}

/**
 * Recovery request: the rescue phrase signs, together with a NEW main phrase
 * (generated for the occasion) and the wallet that will control the vault.
 * Executable 7 days later by anyone (prepareFinishRecovery).
 */
export async function prepareStartRecovery(a: {
  cluster: Cluster;
  vault: Vault;
  rescueSeed: Uint8Array;
  newSeed: Uint8Array;
  newAuthority: Address;
  guard: LeafGuard;
  currentSlot: bigint;
  /** trustedLeaves(client.buffers(vault), newAuthority). */
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared & { rescueKey: PqKey; newKey: PqKey }> {
  const { vault: v, cluster: c } = a;
  if (v.status !== "open") throw new Error("This vault is closed");
  if (!v.recovery) throw new Error("This vault has no rescue phrase");
  if (v.pending) throw new Error("A rescue request is already pending for this vault");
  const rescueKey = PqKey.derive(a.rescueSeed, c, v.address, v.recovery.keyIndex, "recovery");
  if (!equalBytes(rescueKey.publicKey, v.recovery.key)) throw new Error("This rescue phrase does not match this vault");
  const newKey = PqKey.derive(a.newSeed, c, v.address, v.keyIndex + 1);
  if (equalBytes(newKey.publicKey, v.pqKey)) throw new Error("The new 24 words must differ from the current ones");
  const p = await programPdas(c.programId);
  const header = { nonce: v.nonce, expirySlot: a.currentSlot + EXPIRY_SLOTS, maxFeeBps: 0 };
  const d = digest(c, v.address, TAG.START_RECOVERY, header, I.params.startRecovery(a.newAuthority, newKey.publicKey));
  const rec = await a.guard.sign(rescueKey, { nextLeaf: v.recovery.nextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, { ...header, rotation: true });
  // Safety skip without local state, and leaves already published by a cancelled request of THIS key.
  const fresh = await a.guard.sign(newKey, { nextLeaf: minLeafFor(v, newKey.publicKey), restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, header);
  const r = I.splitSignature(rec.signature);
  const n = I.splitSignature(fresh.signature);
  const [[recBuffer], [newBuffer]] = await Promise.all([recBufferPda(c.programId, v.address, v.nonce, r.head, a.newAuthority), recBufferPda(c.programId, v.address, v.nonce, n.head, a.newAuthority)]);
  const price = a.priorityMicroLamports ?? 0n;
  return {
    rescueKey,
    newKey,
    digest: d,
    leaf: rec.leaf,
    resent: rec.resent && fresh.resent,
    header,
    steps: [
      { label: "write rescue proof", instructions: [...budget(CU.write, price), I.writePqRec(p, a.newAuthority, v.address, recBuffer, v.nonce, r.head)] },
      { label: "write new key proof", instructions: [...budget(CU.write, price), I.writePqRec(p, a.newAuthority, v.address, newBuffer, v.nonce, n.head)] },
      {
        label: "execute",
        instructions: [
          ...budget(CU.rotate, price),
          I.startRecovery(p, { newAuthority: a.newAuthority, vault: v.address, recBuffer, newBuffer, header, newKey: newKey.publicKey, recTail: r.tail, newTail: n.tail }),
        ],
      },
    ],
  };
}

/**
 * Cancellation by the 24 words ALONE: `payer` can be any wallet
 * (the vault's one may be compromised or lost). The rotation reserve is
 * usable, so that a vault running out of leaves can always cancel.
 */
export async function prepareCancelRecovery(a: {
  cluster: Cluster;
  vault: Vault;
  key: PqKey;
  payer: Address;
  guard: LeafGuard;
  currentSlot: bigint;
  bufferLeaves: number[];
  priorityMicroLamports?: bigint;
}): Promise<Prepared> {
  const { vault: v, cluster: c } = a;
  checkKey(v, a.key);
  if (!v.pending) throw new Error("No rescue request is pending");
  const p = await programPdas(c.programId);
  const header = { nonce: v.nonce, expirySlot: a.currentSlot + EXPIRY_SLOTS, maxFeeBps: 0 };
  const d = digest(c, v.address, TAG.CANCEL_RECOVERY, header, I.params.cancelRecovery());
  const s = await a.guard.sign(a.key, { nextLeaf: v.nextLeaf, restoreSkip: true, bufferLeaves: a.bufferLeaves }, d, { ...header, rotation: true });
  const { head, tail } = I.splitSignature(s.signature);
  const [buffer] = await recBufferPda(c.programId, v.address, v.nonce, head, a.payer);
  const price = a.priorityMicroLamports ?? 0n;
  return {
    digest: d,
    leaf: s.leaf,
    resent: s.resent,
    header,
    steps: [
      { label: "write signature", instructions: [...budget(CU.write, price), I.writePqRec(p, a.payer, v.address, buffer, v.nonce, head)] },
      { label: "execute", instructions: [...budget(CU.action, price), I.cancelRecovery(p, { payer: a.payer, vault: v.address, buffer, header, tail })] },
    ],
  };
}

/** Recovery completion, permissionless, once the deadline has passed (cluster clock). */
export async function prepareFinishRecovery(c: Cluster, v: Vault, clusterTime: bigint): Promise<Step> {
  if (!v.pending) throw new Error("No rescue request is pending");
  if (clusterTime < v.pending.unlockAt) throw new Error("The 7-day delay has not passed yet");
  return { label: "execute", instructions: [I.finishRecovery(await programPdas(c.programId), v.address)] };
}
