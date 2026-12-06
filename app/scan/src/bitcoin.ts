import { getJson } from "./http.ts";
import { getPrices } from "./prices.ts";
import { gradeFor, hasFunds, sumUsd } from "./grade.ts";
import { KNOWN_P2PK_BTC } from "./known.ts";
import type { Env } from "./env.ts";
import { ScanFailure, type BitcoinType, type Exposure, type Holding, type Kind, type ScanResult } from "./types.ts";

interface Stats {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
}
interface EsploraAddress {
  chain_stats: Stats;
  mempool_stats: Stats;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
function stats(s: Partial<Stats> | undefined): Stats {
  return {
    funded_txo_count: num(s?.funded_txo_count),
    funded_txo_sum: num(s?.funded_txo_sum),
    spent_txo_count: num(s?.spent_txo_count),
    spent_txo_sum: num(s?.spent_txo_sum),
    tx_count: num(s?.tx_count),
  };
}

async function fetchAddress(env: Env, address: string): Promise<EsploraAddress> {
  const bases = [env.BTC_ESPLORA_URL, "https://mempool.space/api", "https://blockstream.info/api"].filter(Boolean) as string[];
  for (const base of bases) {
    try {
      const d = await getJson<Partial<EsploraAddress>>(`${base}/address/${encodeURIComponent(address)}`);
      if (!d || typeof d !== "object" || !d.chain_stats) continue;
      return { chain_stats: stats(d.chain_stats), mempool_stats: stats(d.mempool_stats) };
    } catch {
      /* next provider */
    }
  }
  throw new ScanFailure("Bitcoin data is out of reach right now. Try again in a minute.", 502);
}

export async function scanBitcoin(env: Env, address: string, type: BitcoinType): Promise<ScanResult> {
  const [data, prices] = await Promise.all([fetchAddress(env, address), getPrices()]);
  const c = data.chain_stats;
  const m = data.mempool_stats;
  const sats = Math.max(0, c.funded_txo_sum - c.spent_txo_sum + (m.funded_txo_sum - m.spent_txo_sum));
  const btc = sats / 1e8;
  const spends = c.spent_txo_count + m.spent_txo_count;

  const holdings: Holding[] = sats > 0 ? [{ network: "Bitcoin", symbol: "BTC", amount: btc, usd: prices.bitcoin ? btc * prices.bitcoin : null }] : [];

  let kind: Kind;
  let exposure: Exposure = "exposed";
  if (KNOWN_P2PK_BTC.has(address)) kind = "btc-p2pk";
  else if (type === "P2TR") kind = "btc-taproot";
  else if (spends > 0) kind = "btc-spent";
  else {
    kind = "btc-hash";
    exposure = "hidden";
  }

  return {
    address,
    family: "bitcoin",
    kind,
    exposure,
    grade: gradeFor(exposure, hasFunds(holdings)),
    holdings,
    totalUsd: sumUsd(holdings),
    unpricedTokens: 0,
    facts: { btcType: type, spends, pendingSpend: m.spent_txo_count > 0, txCount: c.tx_count + m.tx_count },
    checkedAt: new Date().toISOString(),
  };
}
