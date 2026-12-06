import { keccak_256 } from "@noble/hashes/sha3.js";
import type { Address } from "@solana/kit";
import { DOMAIN, PQ_PUBLIC_KEY_LEN, TAG, type Cluster, type SignedAction } from "./constants.ts";
import { concat, u16le, u64le, u8 } from "./bytes.ts";
import { addrBytes } from "./pda.ts";

/** Signed header of every protected action. */
export interface Header {
  nonce: bigint;
  /** Last slot in which the action is valid. */
  expirySlot: bigint;
  /** Maximum accepted fee (or commission), in basis points. */
  maxFeeBps: number;
}

/** Fixed-size parameters of each action (program/src/message.rs). */
export const PARAMS_LEN: Record<SignedAction, number> = {
  [TAG.CREATE_VAULT]: PQ_PUBLIC_KEY_LEN,
  [TAG.WITHDRAW]: 8 + 32,
  [TAG.ROTATE_KEY]: PQ_PUBLIC_KEY_LEN,
  [TAG.CLOSE_VAULT]: 32,
  [TAG.STAKE]: 1 + 8 + 32,
  [TAG.DEACTIVATE]: 1,
  [TAG.SET_RECOVERY]: PQ_PUBLIC_KEY_LEN,
  [TAG.START_RECOVERY]: 32 + PQ_PUBLIC_KEY_LEN,
  [TAG.CANCEL_RECOVERY]: 0,
};

/**
 * keccak256(DOMAIN ‖ program_id ‖ genesis ‖ vault ‖ action ‖ nonce ‖ expiry ‖
 * max_fee ‖ params). Identical to message::digest in the program.
 */
export function digest(c: Cluster, vault: Address, action: SignedAction, h: Header, params: Uint8Array): Uint8Array {
  if (params.length !== PARAMS_LEN[action]) throw new Error(`action ${action}: params must be ${PARAMS_LEN[action]} bytes`);
  if (c.genesisHash.length !== 32) throw new Error("genesis hash must be 32 bytes");
  return keccak_256(
    concat(DOMAIN, addrBytes(c.programId), c.genesisHash, addrBytes(vault), u8(action), u64le(h.nonce), u64le(h.expirySlot), u16le(h.maxFeeBps), params),
  );
}
