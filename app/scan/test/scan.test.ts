import { test } from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import { detectAddress } from "../src/detect.ts";
import { handleScan } from "../src/handler.ts";
import { scanSolana } from "../src/solana.ts";
import { ScanFailure, type ScanResult } from "../src/types.ts";

const SOL_WALLET = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";
const PROGRAM = "3L51qyATEjN2oQUYHMiVXz4SQRPNzeuXVMMNMzEua6pR";
const VAULT_PDA = "DxyRGceKNpNQo1Jfyvt1SZMWzK29V11DzVwg97NePsgT";

test("detect: every family, checksums, junk", () => {
  assert.equal(detectAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa").family, "bitcoin");
  assert.deepEqual(detectAddress("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"), { family: "bitcoin", address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", type: "P2WPKH" });
  assert.equal((detectAddress("bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297") as { type: string }).type, "P2TR");
  assert.equal(detectAddress("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045").address, "0xd8da6bf26964af9d7eed9e03e53415d37aa96045");
  assert.throws(() => detectAddress("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046"), /checksum/);
  assert.throws(() => detectAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"), /checksum/);
  assert.equal(detectAddress(` ${SOL_WALLET}\n`).family, "solana");
  for (const bad of ["", "hello", "a b", "x".repeat(200), "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", "<script>"]) {
    assert.throws(() => detectAddress(bad), ScanFailure);
  }
});

const req = (body: string, init: RequestInit = {}) =>
  new Request("http://x/api/scan", { method: "POST", headers: { "content-type": "application/json" }, body, ...init });

test("handler: method, type, size, shape; no CORS; no-store", async () => {
  const get = await handleScan(new Request("http://x/api/scan"), {});
  assert.equal(get.status, 405);
  assert.equal((await handleScan(req("{}", { headers: { "content-type": "text/plain" } }), {})).status, 415);
  assert.equal((await handleScan(req(JSON.stringify({ address: "x".repeat(2000) })), {})).status, 413);
  assert.equal((await handleScan(req("not json"), {})).status, 400);
  assert.equal((await handleScan(req(JSON.stringify({ address: 42 })), {})).status, 400);
  const r = await handleScan(req(JSON.stringify({ address: "nope" })), {});
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.match((await r.json()).error, /not a Bitcoin/);
});

test("handler: rate limit per IP", async () => {
  const ip = { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" };
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await handleScan(req(JSON.stringify({ address: "nope" }), { headers: ip }), {})).status;
  assert.equal(last, 429);
});

// --- Solana with a mocked RPC ---
function vaultData(open: boolean, principals: bigint[]): string {
  const d = new Uint8Array(232);
  d[0] = 3; d[1] = 1; d[3] = open ? 0 : 1;
  d.set(bs58.decode(SOL_WALLET), 4);
  let mask = 0;
  const v = new DataView(d.buffer);
  principals.forEach((p, i) => { mask |= 1 << i; v.setBigUint64(110 + 8 * i, p, true); });
  d[109] = mask;
  return Buffer.from(d).toString("base64");
}
function mockRpc(account: { owner: string; lamports: number; data?: string } | null) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const url = String(_url);
    if (url.includes("coingecko")) return Response.json({ solana: { usd: 100 } });
    const body = JSON.parse(String(init?.body));
    if (body.method === "getAccountInfo") {
      return Response.json({ result: { value: account && { owner: account.owner, executable: false, lamports: account.lamports, data: [account.data ?? "", "base64"] } } });
    }
    if (body.method === "getMinimumBalanceForRentExemption") return Response.json({ result: 1_828_800 });
    if (body.method === "getTokenAccountsByOwner") return Response.json({ result: { value: [] } });
    return Response.json({ error: { message: "?" } });
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
const solScan = (addr: string, env = {}) => scanSolana({ SOLANA_RPC_URL: "http://rpc", ...env }, addr, bs58.decode(addr));

test("solana: wallet with SOL is F, empty wallet is B", async () => {
  let undo = mockRpc({ owner: "11111111111111111111111111111111", lamports: 2e9 });
  let r: ScanResult = await solScan(SOL_WALLET);
  undo();
  assert.equal(r.kind, "sol-wallet"); assert.equal(r.grade, "F"); assert.equal(r.totalUsd, 200);
  undo = mockRpc(null);
  r = await solScan(SOL_WALLET);
  undo();
  assert.equal(r.grade, "B");
});

test("solana: an open SafeVaultQ vault is protected (A), staked principal counted", async () => {
  const undo = mockRpc({ owner: PROGRAM, lamports: 1_500_000_000 + 1_828_800, data: vaultData(true, [1_000_000_000n, 500_000_000n]) });
  const r = await solScan(VAULT_PDA, { SAFEVAULTQ_PROGRAM_ID: PROGRAM });
  undo();
  assert.equal(r.kind, "sol-safevaultq"); assert.equal(r.exposure, "protected"); assert.equal(r.grade, "A");
  assert.deepEqual(r.facts.vault, { open: true, owner: SOL_WALLET, stakedSol: 1.5, stakes: 2 });
  assert.equal(r.totalUsd, 300);
});

test("solana: no vault badge without the program id, for a closed vault, or for a forged layout", async () => {
  let undo = mockRpc({ owner: PROGRAM, lamports: 1e9, data: vaultData(true, []) });
  let r = await solScan(VAULT_PDA); // mainnet program unknown
  undo();
  assert.equal(r.kind, "sol-pda");
  undo = mockRpc({ owner: PROGRAM, lamports: 0, data: vaultData(false, []) });
  r = await solScan(VAULT_PDA, { SAFEVAULTQ_PROGRAM_ID: PROGRAM });
  undo();
  assert.equal(r.kind, "sol-safevaultq"); assert.equal(r.exposure, "not-a-key"); assert.equal(r.grade, "—");
  // same data, different owner: not a vault
  undo = mockRpc({ owner: "Evi1111111111111111111111111111111111111111", lamports: 1e9, data: vaultData(true, []) });
  r = await solScan(VAULT_PDA, { SAFEVAULTQ_PROGRAM_ID: PROGRAM });
  undo();
  assert.equal(r.kind, "sol-pda");
  // wrong size: not a vault
  undo = mockRpc({ owner: PROGRAM, lamports: 1e9, data: Buffer.alloc(128, 3).toString("base64") });
  r = await solScan(VAULT_PDA, { SAFEVAULTQ_PROGRAM_ID: PROGRAM });
  undo();
  assert.equal(r.kind, "sol-pda");
});
