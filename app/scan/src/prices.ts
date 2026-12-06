import { getJson } from "./http.ts";

/** CoinGecko ids of the native assets; stablecoins count as $1. */
const IDS = ["bitcoin", "ethereum", "solana", "binancecoin", "polygon-ecosystem-token"] as const;
export type PriceId = (typeof IDS)[number];
export type Prices = Partial<Record<PriceId, number>>;

/** Fallback: Coinbase public spot prices, no key (CoinGecko often rejects Cloudflare's shared IPs). */
const COINBASE: Record<PriceId, string> = {
  bitcoin: "BTC",
  ethereum: "ETH",
  solana: "SOL",
  binancecoin: "BNB",
  "polygon-ecosystem-token": "POL",
};

const TTL = 5 * 60_000;
let cache: { at: number; prices: Prices } | null = null;
let inflight: Promise<Prices> | null = null;

const ok = (p: unknown): p is number => typeof p === "number" && Number.isFinite(p) && p > 0;

async function coingecko(): Promise<Prices> {
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${IDS.join(",")}&vs_currencies=usd`;
  const data = await getJson<Record<string, { usd?: unknown }>>(url, 5000);
  const prices: Prices = {};
  for (const id of IDS) {
    const p = data[id]?.usd;
    if (ok(p)) prices[id] = p;
  }
  return prices;
}

async function coinbase(ids: PriceId[]): Promise<Prices> {
  const prices: Prices = {};
  await Promise.all(
    ids.map(async (id) => {
      try {
        const d = await getJson<{ data?: { amount?: unknown; currency?: unknown } }>(`https://api.coinbase.com/v2/prices/${COINBASE[id]}-USD/spot`, 5000);
        const p = typeof d.data?.amount === "string" ? Number(d.data.amount) : NaN;
        if (d.data?.currency === "USD" && ok(p)) prices[id] = p;
      } catch {
        /* missing price: usd = null */
      }
    }),
  );
  return prices;
}

/** Never throws: CoinGecko, then Coinbase for what is missing, else the last known prices. A missing price gives usd = null. */
export function getPrices(): Promise<Prices> {
  if (cache && Date.now() - cache.at < TTL && IDS.every((id) => cache!.prices[id])) return Promise.resolve(cache.prices);
  inflight ??= (async () => {
    try {
      const prices: Prices = await coingecko().catch(() => ({}));
      const missing = IDS.filter((id) => !prices[id]);
      if (missing.length) Object.assign(prices, await coinbase(missing));
      const merged = { ...(cache?.prices ?? {}), ...prices };
      cache = { at: Date.now(), prices: merged };
      return merged;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
