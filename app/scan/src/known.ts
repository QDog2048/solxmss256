/** Addresses that chain data alone cannot classify. EVM in lowercase. */

/** Bitcoin addresses whose public key is known from old P2PK outputs. */
export const KNOWN_P2PK_BTC = new Set(["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"]);

/** EVM burn addresses: nobody holds a key. */
export const EVM_BURN = new Set([
  "0x0000000000000000000000000000000000000000",
  "0x000000000000000000000000000000000000dead",
  "0xdead000000000000000042069420694206942069",
]);

/** Solana burn or system addresses. */
export const SOL_BURN = new Set(["1nc1nerator11111111111111111111111111111111", "11111111111111111111111111111111"]);
