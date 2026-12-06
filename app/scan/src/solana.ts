import { ed25519 } from "@noble/curves/ed25519.js";
import bs58 from "bs58";
import { postJson } from "./http.ts";
import { getPrices } from "./prices.ts";
import { gradeFor, hasFunds, sumUsd } from "./grade.ts";
import { SOL_BURN } from "./known.ts";
import type { Env } from "./env.ts";
import { ScanFailure, type Exposure, type Facts, type Holding, type Kind, type ScanResult } from "./types.ts";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const STABLES: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
};

/** Layout of a SafeVaultQ vault (sdk/src/constants.ts, VAULT and DISC). */
const VAULT = { DISC: 3, VERSION: 1, LEN: 232, STATUS: 3, OWNER: 4, STAKE_MASK: 109, PRINCIPALS: 110, OPEN: 0, CLOSED: 1 } as const;

type Rpc<T> = { result?: T; error?: unknown };
interface AccountInfo {
  value: { owner: string; executable: boolean; lamports: number; space?: number; data: [string, string] } | null;
}
interface TokenAccounts {
  value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { uiAmount?: number | null } } } } } }[];
}

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const r = await postJson<Rpc<T>>(url, { jsonrpc: "2.0", id: 1, method, params }, 9000);
  if (r.error !== undefined || r.result === undefined) throw new ScanFailure("Solana data is out of reach right now. Try again in a minute.", 502);
  return r.result;
}

function onCurve(bytes: Uint8Array) {
  try {
    ed25519.Point.fromBytes(bytes);
    return true;
  } catch {
    return false;
  }
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset + o, 8).getBigUint64(0, true);

/**
 * Reads a SafeVaultQ vault. Only our program can create an account it owns, and it only creates them at
 * its PDA addresses: owner + type + version + size are enough to recognize a vault, without re-deriving the PDA.
 */
function readVault(data: Uint8Array): Facts["vault"] | null {
  if (data.length !== VAULT.LEN || data[0] !== VAULT.DISC || data[1] !== VAULT.VERSION) return null;
  const status = data[VAULT.STATUS];
  if (status !== VAULT.OPEN && status !== VAULT.CLOSED) return null;
  const mask = data[VAULT.STAKE_MASK]!;
  let staked = 0n;
  let stakes = 0;
  for (let i = 0; i < 8; i++) {
    if (mask & (1 << i)) {
      staked += u64(data, VAULT.PRINCIPALS + 8 * i);
      stakes++;
    }
  }
  return {
    open: status === VAULT.OPEN,
    owner: bs58.encode(data.subarray(VAULT.OWNER, VAULT.OWNER + 32)),
    stakedSol: Number(staked) / 1e9,
    stakes,
  };
}

export async function scanSolana(env: Env, address: string, bytes: Uint8Array): Promise<ScanResult> {
  const url = env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const program = env.SAFEVAULTQ_PROGRAM_ID?.trim() || null;
  const isKey = onCurve(bytes);
  const [info, prices, ...tokenLists] = await Promise.all([
    rpc<AccountInfo>(url, "getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" }]),
    getPrices(),
    ...TOKEN_PROGRAMS.map((programId) =>
      rpc<TokenAccounts>(url, "getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]).catch(() => null),
    ),
  ]);

  const acct = info.value;
  const lamports = acct && Number.isFinite(acct.lamports) && acct.lamports > 0 ? acct.lamports : 0;
  const sol = lamports / 1e9;
  const solUsd = (n: number) => (prices.solana ? n * prices.solana : null);
  const holdings: Holding[] = [];
  const facts: Facts = {};
  const done = (kind: Kind, exposure: Exposure, unpricedTokens = 0): ScanResult => {
    holdings.sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));
    return {
      address,
      family: "solana",
      kind,
      exposure,
      grade: gradeFor(exposure, hasFunds(holdings) || unpricedTokens > 0),
      holdings,
      totalUsd: sumUsd(holdings),
      unpricedTokens,
      facts,
      checkedAt: new Date().toISOString(),
    };
  };

  if (SOL_BURN.has(address)) return done("burn", "not-a-key");

  // SafeVaultQ vault: re-read the full account (232 bytes) only if our program owns it.
  if (program && acct?.owner === program && !isKey) {
    const full = await rpc<AccountInfo>(url, "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
    const vault = full.value?.owner === program && full.value.data?.[1] === "base64" ? readVault(b64(full.value.data[0])) : null;
    if (vault) {
      facts.vault = vault;
      // The account's rent reserve is not a deposit: only the balance above it is shown.
      const rent = await rpc<number>(url, "getMinimumBalanceForRentExemption", [VAULT.LEN]).catch(() => 0);
      const free = Math.max(0, lamports - (Number.isFinite(rent) && rent > 0 ? rent : 0)) / 1e9;
      if (free > 0) holdings.push({ network: "Solana", symbol: "SOL", amount: free, usd: solUsd(free) });
      if (vault.stakedSol > 0) holdings.push({ network: "Solana", symbol: "SOL staked", amount: vault.stakedSol, usd: solUsd(vault.stakedSol) });
      return done("sol-safevaultq", vault.open ? "protected" : "not-a-key");
    }
  }

  if (sol > 0) holdings.push({ network: "Solana", symbol: "SOL", amount: sol, usd: solUsd(sol) });
  let unpriced = 0;
  const stableTotals: Record<string, number> = {};
  for (const list of tokenLists) {
    if (!list || !Array.isArray(list.value)) continue;
    for (const acc of list.value) {
      const i = acc?.account?.data?.parsed?.info;
      const amount = i?.tokenAmount?.uiAmount;
      if (!i?.mint || typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) continue;
      const stable = STABLES[i.mint];
      if (stable) stableTotals[stable] = (stableTotals[stable] ?? 0) + amount;
      else unpriced++;
    }
  }
  for (const [symbol, amount] of Object.entries(stableTotals)) holdings.push({ network: "Solana", symbol, amount, usd: amount });
  if (tokenLists.some((l) => l === null)) facts.tokensFailed = true;

  const owner = acct?.owner;
  if (isKey && owner && owner !== SYSTEM_PROGRAM) {
    facts.programOwner = owner;
    facts.executable = acct?.executable === true;
    return done("sol-program-owned", "depends", unpriced);
  }
  if (!isKey) return done("sol-pda", "not-a-key", unpriced);
  return done("sol-wallet", "exposed", unpriced);
}
