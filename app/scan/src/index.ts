import { detectAddress } from "./detect.ts";
import { scanBitcoin } from "./bitcoin.ts";
import { scanEvm } from "./evm.ts";
import { scanSolana } from "./solana.ts";
import type { Env } from "./env.ts";
import type { ScanResult } from "./types.ts";

export async function scan(env: Env, raw: string): Promise<ScanResult> {
  const d = detectAddress(raw);
  switch (d.family) {
    case "bitcoin":
      return scanBitcoin(env, d.address, d.type);
    case "evm":
      return scanEvm(env, d.address);
    case "solana":
      return scanSolana(env, d.address, d.bytes);
  }
}
