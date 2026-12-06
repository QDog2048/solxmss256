/** Worker variables (all optional). RPC URLs with a key are Worker secrets, never exposed to the front end. */
export interface Env {
  /** Dedicated Solana mainnet RPC (Helius or other); the public RPC rate-limits quickly. */
  SOLANA_RPC_URL?: string;
  /** SafeVaultQ program address on the Solana RPC's network; empty until mainnet launches. */
  SAFEVAULTQ_PROGRAM_ID?: string;
  /** Dedicated devnet RPC (with key) relayed by /api/rpc for the beta app. */
  DEVNET_RPC_URL?: string;
  /** SafeVaultQ program on devnet: the only program /api/rpc allows listing (getProgramAccounts). */
  SAFEVAULTQ_DEVNET_PROGRAM_ID?: string;
  BTC_ESPLORA_URL?: string;
  RPC_ETHEREUM?: string;
  RPC_BASE?: string;
  RPC_ARBITRUM?: string;
  RPC_OPTIMISM?: string;
  RPC_POLYGON?: string;
  RPC_BSC?: string;
}
