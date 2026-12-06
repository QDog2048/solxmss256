import { postJson } from "./http.ts";
import { getPrices, type PriceId } from "./prices.ts";
import { gradeFor, hasFunds, sumUsd } from "./grade.ts";
import { EVM_BURN } from "./known.ts";
import type { Env } from "./env.ts";
import { ScanFailure, type Exposure, type Holding, type Kind, type ScanResult } from "./types.ts";

interface Token {
  symbol: string;
  address: string;
  decimals: number;
}
interface Chain {
  name: string;
  rpc: (env: Env) => string;
  native: string;
  priceId: PriceId;
  stables: Token[];
}

const CHAINS: Chain[] = [
  {
    name: "Ethereum",
    rpc: (e) => e.RPC_ETHEREUM || "https://ethereum-rpc.publicnode.com",
    native: "ETH",
    priceId: "ethereum",
    stables: [
      { symbol: "USDC", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
      { symbol: "USDT", address: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
    ],
  },
  {
    name: "Base",
    rpc: (e) => e.RPC_BASE || "https://base-rpc.publicnode.com",
    native: "ETH",
    priceId: "ethereum",
    stables: [{ symbol: "USDC", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 }],
  },
  {
    name: "Arbitrum",
    rpc: (e) => e.RPC_ARBITRUM || "https://arbitrum-one-rpc.publicnode.com",
    native: "ETH",
    priceId: "ethereum",
    stables: [
      { symbol: "USDC", address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", decimals: 6 },
      { symbol: "USDT", address: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", decimals: 6 },
    ],
  },
  {
    name: "Optimism",
    rpc: (e) => e.RPC_OPTIMISM || "https://optimism-rpc.publicnode.com",
    native: "ETH",
    priceId: "ethereum",
    stables: [
      { symbol: "USDC", address: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", decimals: 6 },
      { symbol: "USDT", address: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", decimals: 6 },
    ],
  },
  {
    name: "Polygon",
    rpc: (e) => e.RPC_POLYGON || "https://polygon-bor-rpc.publicnode.com",
    native: "POL",
    priceId: "polygon-ecosystem-token",
    stables: [
      { symbol: "USDC", address: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", decimals: 6 },
      { symbol: "USDT", address: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", decimals: 6 },
    ],
  },
  {
    name: "BNB Chain",
    rpc: (e) => e.RPC_BSC || "https://bsc-rpc.publicnode.com",
    native: "BNB",
    priceId: "binancecoin",
    stables: [
      { symbol: "USDC", address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18 },
      { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
    ],
  },
];

const SEL = { balanceOf: "0x70a08231", getOwners: "0xa0e67e2b", getThreshold: "0xe75235b8", nonce: "0xaffed0e0" };
/** EIP-7702 delegation: the account remains an EOA with its private key. */
const DELEGATION_PREFIX = "0xef0100";
const HEX = /^0x[0-9a-fA-F]*$/;

type RpcReply = { id: number; result?: unknown };

async function rpcBatch(url: string, calls: { method: string; params: unknown[] }[]): Promise<(string | null)[]> {
  const body = calls.map((c, id) => ({ jsonrpc: "2.0", id, ...c }));
  const replies = await postJson<RpcReply[] | RpcReply>(url, body, 8000);
  const list = Array.isArray(replies) ? replies : [replies];
  const out: (string | null)[] = calls.map(() => null);
  for (const r of list) {
    if (r && typeof r.id === "number" && r.id >= 0 && r.id < calls.length && typeof r.result === "string" && HEX.test(r.result)) out[r.id] = r.result;
  }
  return out;
}

const ZERO = 0n;
const pad = (addr: string) => addr.slice(2).padStart(64, "0");
const big = (h: string | null | undefined) => (h && h !== "0x" ? BigInt(h) : ZERO);
const toUnits = (v: bigint, decimals: number) => Number(v) / 10 ** decimals;
const isContract = (code: string) => code !== "0x" && code.length > 2 && !code.toLowerCase().startsWith(DELEGATION_PREFIX);

interface ChainState {
  chain: Chain;
  ok: boolean;
  nonce: number;
  native: bigint;
  stables: bigint[];
  code: string;
  safe?: { owners: number; threshold: number; nonce: number };
}

async function scanChain(env: Env, chain: Chain, address: string): Promise<ChainState> {
  const url = chain.rpc(env);
  try {
    const r = await rpcBatch(url, [
      { method: "eth_getTransactionCount", params: [address, "latest"] },
      { method: "eth_getBalance", params: [address, "latest"] },
      { method: "eth_getCode", params: [address, "latest"] },
      ...chain.stables.map((t) => ({ method: "eth_call", params: [{ to: t.address, data: SEL.balanceOf + pad(address) }, "latest"] })),
    ]);
    if (r[0] === null || r[1] === null) throw new Error("missing");
    const state: ChainState = {
      chain,
      ok: true,
      nonce: Number(big(r[0])),
      native: big(r[1]),
      code: r[2] ?? "0x",
      // a balanceOf longer than 32 bytes is not a uint256: ignored
      stables: chain.stables.map((_, i) => (r[3 + i] && r[3 + i]!.length <= 66 ? big(r[3 + i]!) : ZERO)),
    };
    if (isContract(state.code)) {
      const s = await rpcBatch(url, [
        { method: "eth_call", params: [{ to: address, data: SEL.getOwners }, "latest"] },
        { method: "eth_call", params: [{ to: address, data: SEL.getThreshold }, "latest"] },
        { method: "eth_call", params: [{ to: address, data: SEL.nonce }, "latest"] },
      ]).catch(() => [null, null, null]);
      if (s[0] && s[0].length >= 2 + 128 && s[1] && s[1].length <= 66 && (!s[2] || s[2].length <= 66)) {
        const owners = Number(BigInt("0x" + s[0].slice(2 + 64, 2 + 128)));
        const threshold = Number(big(s[1]));
        if (owners > 0 && owners < 1000 && threshold > 0 && threshold <= owners) state.safe = { owners, threshold, nonce: Number(big(s[2])) };
      }
    }
    return state;
  } catch {
    return { chain, ok: false, nonce: 0, native: ZERO, code: "0x", stables: [] };
  }
}

export async function scanEvm(env: Env, address: string): Promise<ScanResult> {
  const [states, prices] = await Promise.all([Promise.all(CHAINS.map((c) => scanChain(env, c, address))), getPrices()]);
  const ok = states.filter((s) => s.ok);
  if (ok.length === 0) throw new ScanFailure("EVM data is out of reach right now. Try again in a minute.", 502);

  const holdings: Holding[] = [];
  for (const s of ok) {
    if (s.native > ZERO) {
      const amount = toUnits(s.native, 18);
      const p = prices[s.chain.priceId];
      holdings.push({ network: s.chain.name, symbol: s.chain.native, amount, usd: p ? amount * p : null });
    }
    s.chain.stables.forEach((t, i) => {
      if (s.stables[i]! > ZERO) {
        const amount = toUnits(s.stables[i]!, t.decimals);
        holdings.push({ network: s.chain.name, symbol: t.symbol, amount, usd: amount });
      }
    });
  }
  holdings.sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));

  const contractOn = ok.filter((s) => isContract(s.code));
  const delegated = ok.some((s) => s.code.toLowerCase().startsWith(DELEGATION_PREFIX));
  const signedOn = ok.filter((s) => s.nonce > 0).map((s) => ({ chain: s.chain.name, nonce: s.nonce }));
  const failed = states.filter((s) => !s.ok).map((s) => s.chain.name);
  const safeState = contractOn.find((s) => s.safe)?.safe;

  let kind: Kind;
  let exposure: Exposure;
  if (EVM_BURN.has(address)) {
    kind = "burn";
    exposure = "not-a-key";
  } else if (contractOn.length > 0) {
    if (safeState && contractOn.some((s) => s.safe && s.safe.nonce > 0)) {
      kind = "evm-safe";
      exposure = "exposed";
    } else {
      kind = "evm-contract";
      exposure = "depends";
    }
  } else if (signedOn.length > 0) {
    kind = "evm-signed";
    exposure = "exposed";
  } else {
    kind = "evm-fresh";
    exposure = "hidden";
  }

  return {
    address,
    family: "evm",
    kind,
    exposure,
    grade: gradeFor(exposure, hasFunds(holdings)),
    holdings,
    totalUsd: sumUsd(holdings),
    unpricedTokens: 0,
    facts: {
      signedOn,
      contractOn: contractOn.map((s) => s.chain.name),
      ...(safeState ? { safe: { owners: safeState.owners, threshold: safeState.threshold } } : {}),
      delegated,
      ...(failed.length ? { failed } : {}),
    },
    checkedAt: new Date().toISOString(),
  };
}
