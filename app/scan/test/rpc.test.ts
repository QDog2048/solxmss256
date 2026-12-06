import { test } from "node:test";
import assert from "node:assert/strict";
import { handleRpc, rejectCall } from "../src/rpc.ts";

const PROG = "3L51qyATEjN2oQUYHMiVXz4SQRPNzeuXVMMNMzEua6pR";
const env = { DEVNET_RPC_URL: "http://upstream/?api-key=SECRET", SAFEVAULTQ_DEVNET_PROGRAM_ID: PROG };
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://x/api/rpc", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("rpc: allowlist and program restriction", () => {
  assert.equal(rejectCall({ jsonrpc: "2.0", id: 1, method: "getBalance", params: ["x"] }, PROG), null);
  assert.equal(rejectCall({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: ["tx"] }, PROG), null);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "requestAirdrop", params: [] }, PROG)!, /not allowed/);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getTokenLargestAccounts" }, PROG)!, /not allowed/);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: ["Stake11111111111111111111111111111111111111"] }, PROG)!, /SafeVaultQ/);
  assert.equal(rejectCall({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [PROG, {}] }, PROG), null);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [PROG] }, undefined)!, /SafeVaultQ/);
  assert.match(rejectCall({ id: 1, method: "getBalance" }, PROG)!, /Invalid/);
  assert.match(rejectCall({ jsonrpc: "2.0", method: "__proto__" }, PROG)!, /not allowed/);
});

test("rpc: forwards allowed calls, hides nothing secret, no CORS", async () => {
  const real = globalThis.fetch;
  let seen = "";
  globalThis.fetch = (async (u: string, init?: RequestInit) => { seen = String(u); return Response.json({ jsonrpc: "2.0", result: 5, id: JSON.parse(String(init?.body)).id }); }) as typeof fetch;
  try {
    const r = await handleRpc(post({ jsonrpc: "2.0", id: 7, method: "getSlot" }), env);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { jsonrpc: "2.0", result: 5, id: 7 });
    assert.equal(seen, env.DEVNET_RPC_URL);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
    const bad = await handleRpc(post({ jsonrpc: "2.0", id: 8, method: "requestAirdrop", params: ["a", 1] }), env);
    assert.equal(bad.status, 403);
    assert.ok(!(await bad.text()).includes("SECRET"));
    const batch = await handleRpc(post([{ jsonrpc: "2.0", id: 1, method: "getSlot" }, { jsonrpc: "2.0", id: 2, method: "getHealth" }]), env);
    assert.equal(batch.status, 403);
  } finally {
    globalThis.fetch = real;
  }
});

test("rpc: method, type, size, batch limits; unconfigured", async () => {
  assert.equal((await handleRpc(new Request("http://x/api/rpc"), env)).status, 405);
  assert.equal((await handleRpc(post({}, { "content-type": "text/plain" }), env)).status, 415);
  assert.equal((await handleRpc(post("x".repeat(20_000)), env)).status, 413);
  assert.equal((await handleRpc(post("{"), env)).status, 400);
  assert.equal((await handleRpc(post(Array(9).fill({ jsonrpc: "2.0", id: 1, method: "getSlot" })), env)).status, 400);
  assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 1, method: "getSlot" }), {})).status, 503);
});

test("rpc: activity feed only for our program and real vaults", async () => {
  const sig = "5".repeat(88);
  assert.equal(rejectCall({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [PROG, { limit: 40 }] }, PROG), null);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [PROG, { limit: 1000 }] }, PROG)!, /limit/);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [PROG] }, PROG)!, /limit/);
  assert.equal(rejectCall({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [sig, { encoding: "json", maxSupportedTransactionVersion: 0 }] }, PROG), null);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [sig, { encoding: "jsonParsed" }] }, PROG)!, /json/);
  assert.match(rejectCall({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: ["x"] }, PROG)!, /Invalid/);

  const VAULT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const OTHER = "So11111111111111111111111111111111111111112";
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body));
    if (Array.isArray(b) && b[0]?.method === "getAccountInfo")
      return Response.json(
        b.map((c: { id: number; params: string[] }) => ({
          jsonrpc: "2.0",
          id: c.id,
          result: { value: c.params[0] === VAULT ? { owner: PROG, data: [btoa(String.fromCharCode(3)), "base64"] } : { owner: "11111111111111111111111111111111", data: ["", "base64"] } },
        })),
      );
    return Response.json({ jsonrpc: "2.0", result: [], id: b.id });
  }) as typeof fetch;
  try {
    const ok = await handleRpc(post({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [VAULT, { limit: 20 }] }), env);
    assert.equal(ok.status, 200);
    const prog = await handleRpc(post({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [PROG, { limit: 40 }] }), env);
    assert.equal(prog.status, 200);
    const no = await handleRpc(post({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [OTHER, { limit: 20 }] }), env);
    assert.equal(no.status, 403);
  } finally {
    globalThis.fetch = real;
  }
});

test("mainnet relay uses the mainnet RPC and only lists the mainnet program", async () => {
  const MAIN = "BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L";
  const menv = { ...env, SOLANA_RPC_URL: "http://mainnet/?api-key=SECRET", SAFEVAULTQ_PROGRAM_ID: MAIN };
  const orig = globalThis.fetch;
  let seen = "";
  globalThis.fetch = (async (u: string) => {
    seen = String(u);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 });
  }) as typeof fetch;
  try {
    assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 1, method: "getSlot" }), menv, "mainnet")).status, 200);
    assert.equal(seen, menv.SOLANA_RPC_URL);
    // the devnet program cannot be listed on the mainnet relay, and vice versa
    assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 2, method: "getProgramAccounts", params: [PROG] }), menv, "mainnet")).status, 403);
    assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 3, method: "getProgramAccounts", params: [MAIN] }), menv, "devnet")).status, 403);
    assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 4, method: "getProgramAccounts", params: [MAIN] }), menv, "mainnet")).status, 200);
    // no mainnet program configured: relay closed
    assert.equal((await handleRpc(post({ jsonrpc: "2.0", id: 5, method: "getSlot" }), { SOLANA_RPC_URL: "http://m" }, "mainnet")).status, 503);
  } finally {
    globalThis.fetch = orig;
  }
});
