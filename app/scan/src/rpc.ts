/**
 * POST /api/rpc (devnet) and /api/rpc-mainnet: Solana JSON-RPC relay from the app to a dedicated RPC.
 * Each network has its own RPC and program; a relay only allows listing the program of ITS network.
 *
 * Why: the public devnet RPC rate-limits quickly (429), and an RPC key in the browser would be readable by anyone.
 * Rules:
 * - only the methods the app calls pass (closed list); getProgramAccounts only on our program;
 * - single request or small batch, limited body; POST JSON only; same origin (no CORS header);
 * - nothing is logged; the RPC key stays a Worker secret and never appears in a response;
 * - per-IP rate limit in the isolate, on top of the Cloudflare rule;
 * - activity: getSignaturesForAddress only on our program or on a vault account (checked upstream:
 *   owner = our program, VAULT discriminator), at most 40 results; getTransaction with json encoding only.
 */
import type { Env } from "./env.ts";

const ALLOWED = new Set([
  "getAccountInfo",
  "getBalance",
  "getEpochInfo",
  "getGenesisHash",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getProgramAccounts",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTransaction",
  "getSlot",
  "getVoteAccounts",
  "sendTransaction",
]);
const MAX_BODY = 16 * 1024;
const MAX_BATCH = 8;
const LIMIT = 240; // requests per minute per IP (the app polls often during an action)
const WINDOW = 60_000;
const buckets = new Map<string, { start: number; count: number }>();

function allow(ip: string): boolean {
  const now = Date.now();
  const b = buckets.get(ip);
  if (!b || now - b.start >= WINDOW) {
    if (buckets.size > 20_000) for (const [k, v] of buckets) if (now - v.start >= WINDOW) buckets.delete(k);
    buckets.set(ip, { start: now, count: 1 });
    return true;
  }
  return ++b.count <= LIMIT;
}

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const rpcError = (status: number, code: number, message: string, id: unknown = null) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id }), { status, headers: HEADERS });

type Call = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

/** null if the call is allowed, otherwise the reason. */
export function rejectCall(c: Call, programId: string | undefined): string | null {
  if (!c || typeof c !== "object" || Array.isArray(c)) return "Invalid request";
  if (c.jsonrpc !== "2.0") return "Invalid request";
  if (typeof c.method !== "string" || !ALLOWED.has(c.method)) return "Method not allowed";
  if (c.params !== undefined && !Array.isArray(c.params)) return "Invalid params";
  if (c.method === "getProgramAccounts") {
    const p = c.params as unknown[] | undefined;
    if (!programId || !p || p[0] !== programId) return "Only the SafeVaultQ program can be listed";
  }
  if (c.method === "getSignaturesForAddress") {
    const p = c.params as unknown[] | undefined;
    const opts = p?.[1] as { limit?: unknown; before?: unknown; until?: unknown } | undefined;
    if (!programId || !p || typeof p[0] !== "string" || !BASE58.test(p[0])) return "Invalid params";
    if (!opts || typeof opts !== "object" || typeof opts.limit !== "number" || opts.limit < 1 || opts.limit > MAX_SIGNATURES) return `Set a limit of at most ${MAX_SIGNATURES}`;
  }
  if (c.method === "getTransaction") {
    const p = c.params as unknown[] | undefined;
    const opts = p?.[1] as { encoding?: unknown } | undefined;
    if (!p || typeof p[0] !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(p[0])) return "Invalid params";
    if (!opts || opts.encoding !== "json") return "Only json encoding";
  }
  return null;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_SIGNATURES = 40;
/** VAULT in sdk/src/constants.ts (DISC.VAULT). */
const DISC_VAULT = 3;
const vaults = new Set<string>();

/** Addresses whose history is requested: our program, or vault accounts (checked upstream, cached). */
async function onlyVaults(calls: Call[], upstream: string, programId: string): Promise<boolean> {
  const want = [
    ...new Set(
      calls
        .filter((c) => c.method === "getSignaturesForAddress")
        .map((c) => (c.params as string[])[0]!)
        .filter((a) => a !== programId && !vaults.has(a)),
    ),
  ];
  if (want.length === 0) return true;
  const body = want.map((a, i) => ({ jsonrpc: "2.0", id: i, method: "getAccountInfo", params: [a, { encoding: "base64", dataSlice: { offset: 0, length: 1 } }] }));
  const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return false;
  const out = (await res.json()) as { id: number; result?: { value: { owner: string; data: [string, string] } | null } }[];
  for (const r of out) {
    const v = r.result?.value;
    if (!v || v.owner !== programId || atob(v.data[0]).charCodeAt(0) !== DISC_VAULT) return false;
    if (vaults.size > 50_000) vaults.clear();
    vaults.add(want[r.id]!);
  }
  return out.length === want.length;
}

export type Net = "devnet" | "mainnet";

export async function handleRpc(req: Request, env: Env, net: Net = "devnet"): Promise<Response> {
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Use POST." }), { status: 405, headers: { ...HEADERS, allow: "POST" } });
  const upstream = net === "mainnet" ? env.SOLANA_RPC_URL : env.DEVNET_RPC_URL;
  const programId = net === "mainnet" ? env.SAFEVAULTQ_PROGRAM_ID : env.SAFEVAULTQ_DEVNET_PROGRAM_ID;
  if (!upstream || !programId) return rpcError(503, -32000, "RPC relay is not configured");
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return rpcError(415, -32600, "Send JSON");
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  if (!allow(ip)) return rpcError(429, -32005, "Too many requests");

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return rpcError(413, -32600, "Request too large");
  const text = await req.text();
  if (text.length > MAX_BODY) return rpcError(413, -32600, "Request too large");
  let body: Call | Call[];
  try {
    body = JSON.parse(text) as Call | Call[];
  } catch {
    return rpcError(400, -32700, "Parse error");
  }
  const calls = Array.isArray(body) ? body : [body];
  if (calls.length === 0 || calls.length > MAX_BATCH) return rpcError(400, -32600, "Invalid batch");
  for (const c of calls) {
    const why = rejectCall(c, programId);
    if (why) return rpcError(403, -32601, why, (c as Call)?.id ?? null);
  }

  try {
    if (!(await onlyVaults(calls, upstream, programId))) return rpcError(403, -32601, "Only SafeVaultQ vaults have an activity feed");
  } catch {
    return rpcError(502, -32000, "Upstream RPC unreachable");
  }

  let res: Response;
  try {
    res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: text,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return rpcError(502, -32000, "Upstream RPC unreachable");
  }
  // the provider's body is returned as is (no URL or key in it); 429/5xx are kept for the app's retries
  const status = res.status === 200 || res.status === 429 || res.status >= 500 ? res.status : 502;
  return new Response(res.body, { status, headers: HEADERS });
}
