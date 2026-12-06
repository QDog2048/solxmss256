/**
 * Scan API contract. The page imports only this file: the engine returns facts and a `kind`,
 * the page writes the sentences. No UI text here, except error messages.
 */
export type ChainFamily = "bitcoin" | "evm" | "solana";

/**
 * exposed    : the public key is on chain; a quantum computer could derive the private key from it.
 * hidden     : only a hash of the key is public; the key is revealed at the first spend.
 * not-a-key  : nobody holds a private key for this address.
 * depends    : contract or program account: it all depends on the keys that control it.
 * protected  : SafeVaultQ vault; every withdrawal also requires a post-quantum signature.
 */
export type Exposure = "exposed" | "hidden" | "not-a-key" | "depends" | "protected";

/** A: protected or hidden · B: exposed but empty · F: exposed with funds · "—": not a key · "?": depends */
export type Grade = "A" | "B" | "F" | "—" | "?";

export type Kind =
  | "btc-hash" // P2PKH / P2WPKH / P2SH / P2WSH never spent
  | "btc-spent" // has already spent: key (or script) published
  | "btc-taproot" // P2TR: the key is in the address
  | "btc-p2pk" // key known from an old P2PK output
  | "evm-fresh" // EOA with no sent transaction
  | "evm-signed" // EOA that has signed
  | "evm-safe" // Safe that has executed: owners' keys are public
  | "evm-contract" // contract: depends on who controls it
  | "sol-wallet" // system account on the curve: the address is the key
  | "sol-program-owned" // account owned by a program
  | "sol-pda" // off curve: no key
  | "sol-safevaultq" // SafeVaultQ vault
  | "burn";

export type BitcoinType = "P2PKH" | "P2SH" | "P2WPKH" | "P2WSH" | "P2TR";

export interface Holding {
  network: string;
  symbol: string;
  amount: number;
  usd: number | null;
}

export interface Facts {
  /** Bitcoin */
  btcType?: BitcoinType;
  spends?: number;
  pendingSpend?: boolean;
  txCount?: number;
  /** EVM */
  signedOn?: { chain: string; nonce: number }[];
  contractOn?: string[];
  safe?: { owners: number; threshold: number };
  delegated?: boolean;
  /** Solana */
  programOwner?: string;
  executable?: boolean;
  tokensFailed?: boolean;
  /** SafeVaultQ vault */
  vault?: { open: boolean; owner: string; stakedSol: number; stakes: number };
  /** Networks that did not answer: the result may be incomplete. */
  failed?: string[];
}

export interface ScanResult {
  address: string;
  family: ChainFamily;
  kind: Kind;
  exposure: Exposure;
  grade: Grade;
  holdings: Holding[];
  /** null: some holdings have no known price */
  totalUsd: number | null;
  /** Tokens found but without a price. */
  unpricedTokens: number;
  facts: Facts;
  checkedAt: string;
}

export interface ScanError {
  error: string;
}

export class ScanFailure extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
