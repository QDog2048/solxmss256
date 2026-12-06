import type { Exposure, Grade, Holding } from "./types.ts";

/** Below this, a wallet counts as empty (dust). */
export const DUST_USD = 1;

export function sumUsd(holdings: Holding[]): number | null {
  if (holdings.length === 0) return 0;
  let total = 0;
  let priced = false;
  for (const h of holdings) {
    if (h.usd !== null) {
      total += h.usd;
      priced = true;
    }
  }
  return priced ? total : null;
}

/** True if the wallet holds something worth protecting (or something that cannot be priced). */
export function hasFunds(holdings: Holding[]): boolean {
  return holdings.some((h) => (h.usd === null ? h.amount > 0 : h.usd >= DUST_USD));
}

export function gradeFor(exposure: Exposure, funded: boolean): Grade {
  switch (exposure) {
    case "hidden":
    case "protected":
      return "A";
    case "exposed":
      return funded ? "F" : "B";
    case "not-a-key":
      return "—";
    case "depends":
      return "?";
  }
}
