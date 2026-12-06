/**
 * Constants of the on-chain program. Each value is copied from
 * program/src/{consts,state,message}.rs; the integration tests run the
 * real binary and fail if any of them diverges.
 */
import { address, type Address } from "@solana/kit";

export const DOMAIN = new TextEncoder().encode("QVAULT-v1");
export const PQ_PUBLIC_KEY_LEN = 41;
export const PQ_SIGNATURE_LEN = 1037;
/**
 * Signature head uploaded by the "write" tx. The measured maximum is 897 bytes,
 * but ~100 bytes of margin per transaction are kept for the instructions that
 * some wallets add before signing (priority fees, guards). The
 * program accepts any split: this is a client choice.
 */
export const SIG_HEAD_LEN = 800;
export const LEAVES = 256;
/** Leaves 248 to 255 are reserved for key rotation. */
export const LAST_ORDINARY_LEAF = 247;
export const MAX_STAKE_ACCOUNTS = 8;
export const STAKE_ACCOUNT_LEN = 200;
export const MIN_DELEGATION_LAMPORTS = 1_000_000_000n;

export const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
export const STAKE_PROGRAM = address("Stake11111111111111111111111111111111111111");
export const COMPUTE_BUDGET_PROGRAM = address("ComputeBudget111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE = address("BPFLoaderUpgradeab1e11111111111111111111111");

export const SEEDS = {
  config: "config",
  treasury: "treasury",
  vault: "vault",
  pqsig: "pqsig",
  pqrec: "pqrec",
  stake: "stake",
} as const;

export const TAG = {
  INIT_CONFIG: 0,
  SET_FEES: 1,
  WITHDRAW_TREASURY: 2,
  CREATE_VAULT: 3,
  DEPOSIT: 4,
  WRITE_PQ_SIG: 5,
  CLOSE_PQ_BUFFER: 6,
  WITHDRAW: 7,
  ROTATE_KEY: 8,
  CLOSE_VAULT: 9,
  WRITE_PQ_SIG_NEW: 10,
  STAKE: 11,
  DEACTIVATE: 12,
  RECLAIM_STAKE: 13,
  SET_DEPOSIT_CAP: 14,
  SET_RECOVERY: 15,
  START_RECOVERY: 16,
  WRITE_PQ_REC: 17,
  CANCEL_RECOVERY: 18,
  FINISH_RECOVERY: 19,
  CLOSE_PQ_REC: 20,
} as const;

/** Post-quantum signed actions (equal to the instruction tags). */
export type SignedAction =
  | typeof TAG.CREATE_VAULT
  | typeof TAG.WITHDRAW
  | typeof TAG.ROTATE_KEY
  | typeof TAG.CLOSE_VAULT
  | typeof TAG.STAKE
  | typeof TAG.DEACTIVATE
  | typeof TAG.SET_RECOVERY
  | typeof TAG.START_RECOVERY
  | typeof TAG.CANCEL_RECOVERY;

export const DISC = { CONFIG: 1, TREASURY: 2, VAULT: 3, PQSIG: 4, PQREC: 5 } as const;
export const VERSION = 1;

export const CONFIG = {
  BUMP: 2,
  TREASURY_BUMP: 3,
  ADMIN: 4,
  TREASURY_DESTINATION: 36,
  CREATE_FEE: 68,
  COMMISSION_BPS: 76,
  WITHDRAW_FEE_BPS: 78,
  /** Per-vault deposit cap: 0 = no deposits, u64 max = unlimited. */
  DEPOSIT_CAP: 80,
  LEN: 128,
} as const;
export const VAULT = {
  BUMP: 2,
  STATUS: 3,
  OWNER: 4,
  VAULT_ID: 36,
  PQ_KEY: 44,
  NEXT_LEAF: 85,
  KEY_INDEX: 89,
  NONCE: 93,
  CREATED_SLOT: 101,
  STAKE_MASK: 109,
  PRINCIPALS: 110,
  COMMISSIONS: 174,
  NEXT_GEN: 190,
  GENS: 194,
  // Recovery
  /** Wallet that signs now. OWNER stays the original wallet (vault address). */
  AUTHORITY: 226,
  REC_SET: 258,
  REC_KEY: 259,
  REC_KEY_INDEX: 300,
  REC_NEXT_LEAF: 304,
  NEXT_KEY_MIN_LEAF: 308,
  PENDING: 312,
  PENDING_AUTHORITY: 313,
  PENDING_KEY: 345,
  PENDING_NEXT_LEAF: 386,
  PENDING_KEY_INDEX: 390,
  PENDING_UNLOCK: 394,
  NEXT_KEY_MIN_KEY: 402,
  LEN: 448,
  STATUS_OPEN: 0,
  STATUS_CLOSED: 1,
} as const;
export const PQSIG = { BUMP: 2, VAULT: 4, NONCE: 36, HEAD_HASH: 44, HEAD_LEN: 76, HEAD: 78, LEN: 1115 } as const;
/** Recovery buffer: PQSIG offsets + the payer. */
export const PQREC = { PAYER: 1115, LEN: 1147 } as const;
/** Fixed recovery delay: 7 days. */
export const RECOVERY_DELAY_SECS = 604_800n;

/** Caps hard-coded in the program. */
export const UNLIMITED_DEPOSIT_CAP = (1n << 64n) - 1n;
export const CAPS = { CREATE_FEE: 500_000_000n, COMMISSION_BPS: 2_000, WITHDRAW_FEE_BPS: 100 } as const;

/** A network = a program + the genesis hash compiled into its binary. */
export interface Cluster {
  name: "mainnet" | "devnet" | "localnet";
  programId: Address;
  genesisHash: Uint8Array;
}
export const GENESIS = {
  mainnet: Uint8Array.from([
    69, 41, 105, 152, 166, 248, 226, 167, 132, 219, 93, 159, 149, 225, 143, 194, 63, 112, 68, 26, 16, 57, 68, 104, 1, 8, 152, 121, 176, 140, 126, 240,
  ]),
  devnet: Uint8Array.from([
    206, 89, 219, 80, 128, 252, 44, 109, 59, 207, 124, 169, 7, 18, 211, 194, 229, 230, 194, 143, 39, 240, 223, 187, 153, 83, 189, 176, 137, 76, 3, 171,
  ]),
  localnet: new TextEncoder().encode("QVAULT-localnet-not-a-real-chain"),
} as const;
export function cluster(name: Cluster["name"], programId: Address): Cluster {
  return { name, programId, genesisHash: GENESIS[name] };
}
