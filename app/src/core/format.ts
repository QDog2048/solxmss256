/** Exact amounts: SOL stays a string for display and a bigint in lamports. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** "1.5" → 1_500_000_000n. Rejects anything that is not a positive decimal with at most 9 decimal places. */
export function parseSol(input: string): bigint | null {
  const s = input.trim().replace(/,/g, ".");
  if (!/^\d+(\.\d{0,9})?$/.test(s) && !/^\.\d{1,9}$/.test(s)) return null;
  const [int = "0", frac = ""] = s.split(".");
  return BigInt(int || "0") * LAMPORTS_PER_SOL + BigInt((frac + "000000000").slice(0, 9));
}
/** 1_500_000_000n → "1.5"; `digits` limits the decimals shown (truncation, never rounded up; a non-zero amount
 *  below 1 SOL keeps at least its first significant digit: 90_000n, 4 → "0.00009"). */
export function formatSol(lamports: bigint, digits = 9): string {
  const neg = lamports < 0n;
  const v = neg ? -lamports : lamports;
  const int = v / LAMPORTS_PER_SOL;
  const all = (v % LAMPORTS_PER_SOL).toString().padStart(9, "0");
  // Never "0" for a non-zero amount: extend to the first significant digit (still truncated).
  const firstSig = all.search(/[1-9]/);
  const keep = int === 0n && firstSig >= digits ? firstSig + 1 : digits;
  const frac = all.slice(0, keep).replace(/0+$/, "");
  const intStr = int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + intStr + (frac ? "." + frac : "");
}
export const formatBps = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
export const shortAddress = (a: string, n = 4) => (a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);
export function isAddress(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());
}
