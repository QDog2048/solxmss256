/** Instruction encoding, byte for byte as in program/src/processor. */
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM, PQ_PUBLIC_KEY_LEN, PQ_SIGNATURE_LEN, SIG_HEAD_LEN, STAKE_PROGRAM, SYSTEM_PROGRAM, TAG } from "./constants.ts";
import { concat, u16le, u32le, u64le, u8 } from "./bytes.ts";
import { addrBytes } from "./pda.ts";
import { PARAMS_LEN, type Header } from "./digest.ts";

const { READONLY: R, WRITABLE: W, READONLY_SIGNER: RS, WRITABLE_SIGNER: WS } = AccountRole;
type Meta = [Address, AccountRole];
const ix = (programAddress: Address, data: Uint8Array, metas: Meta[]): Instruction =>
  ({ programAddress, data, accounts: metas.map(([address, role]) => ({ address, role })) }) as Instruction;

export function splitSignature(sig: Uint8Array): { head: Uint8Array; tail: Uint8Array } {
  if (sig.length !== PQ_SIGNATURE_LEN) throw new Error("XMSS signature must be 1037 bytes");
  return { head: sig.subarray(0, SIG_HEAD_LEN), tail: sig.subarray(SIG_HEAD_LEN) };
}
const header = (h: Header) => concat(u64le(h.nonce), u64le(h.expirySlot), u16le(h.maxFeeBps));

// ---- signed parameters --------------------------------------------------------
export const params = {
  withdraw: (amount: bigint, dest: Address) => concat(u64le(amount), addrBytes(dest)),
  close: (dest: Address) => addrBytes(dest),
  rotate: (newKey: Uint8Array) => {
    if (newKey.length !== PQ_PUBLIC_KEY_LEN) throw new Error("XMSS public key must be 41 bytes");
    return newKey.slice();
  },
  stake: (index: number, amount: bigint, vote: Address) => concat(u8(index), u64le(amount), addrBytes(vote)),
  deactivate: (index: number) => u8(index),
  /** Recovery key; 41 zeros = remove. */
  setRecovery: (recKey: Uint8Array | null) => {
    if (recKey && recKey.length !== PQ_PUBLIC_KEY_LEN) throw new Error("XMSS public key must be 41 bytes");
    return recKey ? recKey.slice() : new Uint8Array(PQ_PUBLIC_KEY_LEN);
  },
  startRecovery: (newAuthority: Address, newKey: Uint8Array) => {
    if (newKey.length !== PQ_PUBLIC_KEY_LEN) throw new Error("XMSS public key must be 41 bytes");
    return concat(addrBytes(newAuthority), newKey);
  },
  cancelRecovery: () => new Uint8Array(0),
};

// ---- compute budget ------------------------------------------------------------
export function computeUnitLimit(units: number): Instruction {
  return ix(COMPUTE_BUDGET_PROGRAM, concat(u8(2), u32le(units)), []);
}
export function computeUnitPrice(microLamports: bigint): Instruction {
  return ix(COMPUTE_BUDGET_PROGRAM, concat(u8(3), u64le(microLamports)), []);
}

// ---- instructions --------------------------------------------------------------
export interface Pdas {
  programId: Address;
  config: Address;
  treasury: Address;
}

export function writePqSigNew(p: Pdas, owner: Address, vault: Address, buffer: Address, vaultId: bigint, head: Uint8Array) {
  return ix(p.programId, concat(u8(TAG.WRITE_PQ_SIG_NEW), u64le(vaultId), head), [
    [owner, WS],
    [vault, R],
    [buffer, W],
    [SYSTEM_PROGRAM, R],
  ]);
}
export function writePqSig(p: Pdas, owner: Address, vault: Address, buffer: Address, nonce: bigint, head: Uint8Array) {
  return ix(p.programId, concat(u8(TAG.WRITE_PQ_SIG), u64le(nonce), head), [
    [owner, WS],
    [vault, R],
    [buffer, W],
    [SYSTEM_PROGRAM, R],
  ]);
}
export function createVault(
  p: Pdas,
  a: { owner: Address; vault: Address; buffer: Address; vaultId: bigint; pqKey: Uint8Array; maxCreateFee: bigint; expirySlot: bigint; tail: Uint8Array },
) {
  if (a.pqKey.length !== PQ_PUBLIC_KEY_LEN) throw new Error("XMSS public key must be 41 bytes");
  return ix(p.programId, concat(u8(TAG.CREATE_VAULT), u64le(a.vaultId), a.pqKey, u64le(a.maxCreateFee), u64le(a.expirySlot), a.tail), [
    [a.owner, WS],
    [a.vault, W],
    [a.buffer, W],
    [p.config, R],
    [p.treasury, W],
    [SYSTEM_PROGRAM, R],
  ]);
}
export function deposit(p: Pdas, from: Address, vault: Address, amount: bigint) {
  return ix(p.programId, concat(u8(TAG.DEPOSIT), u64le(amount)), [
    [from, WS],
    [vault, W],
    [p.config, R],
    [SYSTEM_PROGRAM, R],
  ]);
}
/** Admin: per-vault deposit cap, in lamports. */
export function setDepositCap(p: Pdas, admin: Address, cap: bigint) {
  return ix(p.programId, concat(u8(TAG.SET_DEPOSIT_CAP), u64le(cap)), [
    [admin, RS],
    [p.config, W],
  ]);
}

/** Execution instruction of a signed action (except rotation). */
export function execAction(
  p: Pdas,
  action: typeof TAG.WITHDRAW | typeof TAG.CLOSE_VAULT | typeof TAG.STAKE | typeof TAG.DEACTIVATE,
  a: { owner: Address; vault: Address; buffer: Address; header: Header; params: Uint8Array; tail: Uint8Array; stakeAccount?: Address; vote?: Address; dest?: Address },
) {
  if (a.params.length !== PARAMS_LEN[action]) throw new Error("bad params length");
  const data = concat(u8(action), header(a.header), a.params, a.tail);
  const base: Meta[] = [
    [a.owner, WS],
    [a.vault, W],
    [a.buffer, W],
  ];
  switch (action) {
    case TAG.WITHDRAW:
    case TAG.CLOSE_VAULT:
      if (!a.dest) throw new Error("destination required");
      return ix(p.programId, data, [...base, [a.dest, W], [p.config, R], [p.treasury, W]]);
    case TAG.STAKE:
      if (!a.stakeAccount || !a.vote) throw new Error("stake account and vote account required");
      return ix(p.programId, data, [...base, [a.stakeAccount, W], [a.vote, R], [p.config, R], [STAKE_PROGRAM, R], [SYSTEM_PROGRAM, R]]);
    case TAG.DEACTIVATE:
      if (!a.stakeAccount) throw new Error("stake account required");
      return ix(p.programId, data, [...base, [a.stakeAccount, W], [STAKE_PROGRAM, R]]);
  }
}
export function rotateKey(
  p: Pdas,
  a: { owner: Address; vault: Address; oldBuffer: Address; newBuffer: Address; header: Header; newKey: Uint8Array; oldTail: Uint8Array; newTail: Uint8Array },
) {
  return ix(p.programId, concat(u8(TAG.ROTATE_KEY), header(a.header), params.rotate(a.newKey), u16le(a.oldTail.length), a.oldTail, a.newTail), [
    [a.owner, WS],
    [a.vault, W],
    [a.oldBuffer, W],
    [a.newBuffer, W],
  ]);
}
export function reclaimStake(p: Pdas, vault: Address, stakeAccount: Address, index: number) {
  return ix(p.programId, concat(u8(TAG.RECLAIM_STAKE), u8(index)), [
    [vault, W],
    [stakeAccount, W],
    [p.config, R],
    [p.treasury, W],
    [STAKE_PROGRAM, R],
  ]);
}
export function closePqBuffer(p: Pdas, owner: Address, vault: Address, buffer: Address) {
  return ix(p.programId, u8(TAG.CLOSE_PQ_BUFFER), [
    [owner, WS],
    [vault, R],
    [buffer, W],
  ]);
}
export function initConfig(
  p: Pdas,
  a: { payer: Address; authority: Address; programData: Address; admin: Address; treasuryDestination: Address; createFee: bigint; commissionBps: number; withdrawFeeBps: number; depositCap: bigint },
) {
  return ix(
    p.programId,
    concat(u8(TAG.INIT_CONFIG), addrBytes(a.admin), addrBytes(a.treasuryDestination), u64le(a.createFee), u16le(a.commissionBps), u16le(a.withdrawFeeBps), u64le(a.depositCap)),
    [
      [a.payer, WS],
      [a.authority, RS],
      [p.config, W],
      [p.treasury, W],
      [a.programData, R],
      [SYSTEM_PROGRAM, R],
    ],
  );
}

// ---- recovery -----------------------------------------------------------------
/** Recovery buffer: any payer (the vault wallet may be lost). */
export function writePqRec(p: Pdas, payer: Address, vault: Address, buffer: Address, nonce: bigint, head: Uint8Array) {
  return ix(p.programId, concat(u8(TAG.WRITE_PQ_REC), u64le(nonce), head), [
    [payer, WS],
    [vault, R],
    [buffer, W],
    [SYSTEM_PROGRAM, R],
  ]);
}
export function closePqRec(p: Pdas, payer: Address, vault: Address, buffer: Address) {
  return ix(p.programId, u8(TAG.CLOSE_PQ_REC), [
    [payer, WS],
    [vault, R],
    [buffer, W],
  ]);
}
/** Add (recBuffer + recTail) or remove (recKey null, no second buffer). */
export function setRecovery(
  p: Pdas,
  a: { authority: Address; vault: Address; mainBuffer: Address; header: Header; recKey: Uint8Array | null; mainTail: Uint8Array; recBuffer?: Address; recTail?: Uint8Array },
) {
  const adding = a.recKey !== null;
  if (adding !== (a.recBuffer !== undefined && a.recTail !== undefined)) throw new Error("recovery proof required to add a key, and only then");
  const data = concat(u8(TAG.SET_RECOVERY), header(a.header), params.setRecovery(a.recKey), u16le(a.mainTail.length), a.mainTail, a.recTail ?? new Uint8Array(0));
  const metas: Meta[] = [
    [a.authority, WS],
    [a.vault, W],
    [a.mainBuffer, W],
  ];
  if (a.recBuffer) metas.push([a.recBuffer, W]);
  return ix(p.programId, data, metas);
}
export function startRecovery(
  p: Pdas,
  a: { newAuthority: Address; vault: Address; recBuffer: Address; newBuffer: Address; header: Header; newKey: Uint8Array; recTail: Uint8Array; newTail: Uint8Array },
) {
  return ix(
    p.programId,
    concat(u8(TAG.START_RECOVERY), header(a.header), params.startRecovery(a.newAuthority, a.newKey), u16le(a.recTail.length), a.recTail, a.newTail),
    [
      [a.newAuthority, WS],
      [a.vault, W],
      [a.recBuffer, W],
      [a.newBuffer, W],
    ],
  );
}
/** Cancellation: main key alone; `payer` can be any wallet. */
export function cancelRecovery(p: Pdas, a: { payer: Address; vault: Address; buffer: Address; header: Header; tail: Uint8Array }) {
  return ix(p.programId, concat(u8(TAG.CANCEL_RECOVERY), header(a.header), a.tail), [
    [a.payer, WS],
    [a.vault, W],
    [a.buffer, W],
  ]);
}
/** Permissionless once the delay has elapsed: only transaction fees are paid. */
export function finishRecovery(p: Pdas, vault: Address) {
  return ix(p.programId, u8(TAG.FINISH_RECOVERY), [[vault, W]]);
}
