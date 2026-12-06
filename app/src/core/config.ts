/** Network and program, fixed at build time (one build, one network). */
import { address, createDefaultRpcTransport, createSolanaRpcFromTransport } from "@solana/kit";
import { cluster, rpcSource, VaultClient, type Cluster } from "@qv/sdk";

const name = (import.meta.env.PUBLIC_QV_CLUSTER ?? "localnet") as Cluster["name"];
const programId = import.meta.env.PUBLIC_QV_PROGRAM_ID;
if (!programId) throw new Error("PUBLIC_QV_PROGRAM_ID is not set (run scripts/init-localnet.ts)");

export const CLUSTER = cluster(name, address(programId));
export const RPC_URL: string = import.meta.env.PUBLIC_QV_RPC ?? "http://127.0.0.1:8899";
export const CHAIN = `solana:${name === "mainnet" ? "mainnet" : name}` as const;
/**
 * Public nodes rate-limit (HTTP 429) and sometimes drop the connection: retry with exponential
 * backoff. Safe: reads are idempotent, and resending an already signed transaction
 * yields the same signature (the network executes it only once).
 */
const baseTransport = createDefaultRpcTransport({ url: RPC_URL });
const transient = (e: unknown) => /\b429\b|Too Many Requests|Failed to fetch|NetworkError|Load failed|\b50[234]\b/i.test(String((e as Error)?.message ?? e));
const transport = (async (req: Parameters<typeof baseTransport>[0]) => {
  for (let i = 0; ; i++) {
    try {
      return await baseTransport(req);
    } catch (e) {
      if (i >= 6 || !transient(e)) throw e;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
}) as typeof baseTransport;
export const rpc = createSolanaRpcFromTransport(transport);
export const client = new VaultClient(rpcSource(rpc), CLUSTER);
/** The built-in test wallet only exists on the local network. */
export const DEV_WALLET_ENABLED = name === "localnet";
