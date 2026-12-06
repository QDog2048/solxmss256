/**
 * POST /api/scan  { "address": "…" }  →  ScanResult | { error }
 *
 * Rules:
 * - POST only: the address never goes into a URL (logs, history, Referer);
 * - no address in the logs, nothing stored;
 * - same origin only: no CORS header, so another site cannot read our responses;
 * - body limited to 1 KB; per-IP rate limit in the isolate, on top of the Cloudflare rule.
 */
import { scan } from "./index.ts";
import type { Env } from "./env.ts";
import { ScanFailure } from "./types.ts";

const MAX_BODY = 1024;
const LIMIT = 20;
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
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

export async function handleScan(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405, { allow: "POST" });
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return json({ error: "Send JSON." }, 415);

  // CF-Connecting-IP is set by Cloudflare; locally, a single key.
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  if (!allow(ip)) return json({ error: "Too many scans from your connection. Wait a minute and try again." }, 429, { "retry-after": "60" });

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return json({ error: "Paste a single address." }, 413);
  let address: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ error: "Paste a single address." }, 413);
    ({ address } = JSON.parse(text) as { address?: unknown });
  } catch {
    return json({ error: "Paste an address to scan." }, 400);
  }
  if (typeof address !== "string") return json({ error: "Paste an address to scan." }, 400);

  try {
    return json(await scan(env, address));
  } catch (e) {
    if (e instanceof ScanFailure && e.status < 500) return json({ error: e.message }, e.status);
    // Deliberately without the address.
    console.error("scan failed:", e instanceof Error ? e.message : String(e));
    const message = e instanceof ScanFailure && !e.message.startsWith("upstream") ? e.message : "A data provider did not answer in time. Try again in a minute.";
    return json({ error: message }, 502);
  }
}
