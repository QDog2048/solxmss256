import { ScanFailure } from "./types.ts";

const UA = "safevaultq-scan/1.0";
/** A response larger than this is not a normal response from any of our providers. */
const MAX_BYTES = 8 * 1024 * 1024;

async function read<T>(res: Response, host: string): Promise<T> {
  if (!res.ok) throw new ScanFailure(`upstream ${host} ${res.status}`, 502);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new ScanFailure(`upstream ${host} too large`, 502);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new ScanFailure(`upstream ${host} too large`, 502);
  return JSON.parse(text) as T;
}

export async function getJson<T>(url: string, timeoutMs = 9000): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json", "user-agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  return read<T>(res, new URL(url).host);
}

export async function postJson<T>(url: string, body: unknown, timeoutMs = 9000): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "user-agent": UA },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return read<T>(res, new URL(url).host);
}
