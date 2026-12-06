// MAINNET multisig proposals: change the fees or the cap, collect the treasury,
// upgrade the program. Members sign on Ledger: the script keeps no member key.
//
//   node mainnet-propose.mjs status                       multisig, proposals and their decoded content
//   node mainnet-propose.mjs show <n>                     one proposal: decoded instructions + verdict
//   node mainnet-propose.mjs ledger-find                  which path of the connected Ledger gives which member
//   node mainnet-propose.mjs propose fees <create SOL> <commission bps> <withdraw bps> --signer <S>
//   node mainnet-propose.mjs propose cap <SOL|unlimited> --signer <S>
//   node mainnet-propose.mjs propose collect [SOL|all] --signer <S>
//   node mainnet-propose.mjs propose upgrade <buffer> [--spill <address>] --signer <S>
//   node mainnet-propose.mjs buffer --payer <key.json> [--so <binary>]   writes the binary into a buffer owned by the vault
//   (add --simulate to propose: build and simulate only, nothing is signed)
//   node mainnet-propose.mjs approve <n> --signer <S>     after reading `show <n>`
//   node mainnet-propose.mjs reject <n> --signer <S>
//   node mainnet-propose.mjs execute <n> --signer <S>     after 2 approvals AND 7 days
//   <S>: ledger | ledger:<path> (e.g. ledger:44'/501'/0'/0') | <key file>.json (local tests)
//
// Each proposal is first simulated as if the vault signed it; nothing is sent if it fails.
// The creator approves it in the same transaction (1/2). The Ledger shows almost nothing of a Squads
// transaction (blind signing): `show <n>` is what tells what it does, to be read before approving.
//
// Local tests: LOCAL=1 RPC=http://127.0.0.1:18899 MS=<multisig> PROGRAM=<program> node mainnet-propose.mjs ...
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, Transaction,
  TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";

const require = createRequire(import.meta.url);
const LOCAL = process.env.LOCAL === "1";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
// Mainnet RPC: RPC=<url> (a private endpoint is recommended; the public one is rate limited).
const RPC = process.env.RPC ?? (LOCAL ? undefined : "https://api.mainnet-beta.solana.com");
if (LOCAL && !/^http:\/\/127\.0\.0\.1:/.test(RPC ?? "")) throw new Error("LOCAL: local validator only");
const MS = new PublicKey(LOCAL ? process.env.MS : "DLGg9s5r7hZjthDbjprz6rTZU5LSAUhtfzJujFnir19o");
const PROGRAM = new PublicKey(LOCAL ? process.env.PROGRAM : "BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L");
const SO_DEFAULT = new URL("../../program/target/deploy-mainnet/quantum_vault.so", import.meta.url).pathname;

// caps hard-coded in the program (program/src/consts.rs) and tags (processor/mod.rs)
const MAX_CREATE_FEE = 500_000_000n, MAX_COMMISSION_BPS = 2000, MAX_WITHDRAW_FEE_BPS = 100;
const TAG = { SET_FEES: 1, WITHDRAW_TREASURY: 2, SET_DEPOSIT_CAP: 14 };
const U64_MAX = (1n << 64n) - 1n;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

const conn = new Connection(RPC, "confirmed");
const [VAULT] = multisig.getVaultPda({ multisigPda: MS, index: 0 });
const [CONFIG] = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM);
const [TREASURY] = PublicKey.findProgramAddressSync([Buffer.from("treasury")], PROGRAM);
const [PROGRAM_DATA] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER);

const die = (m) => { console.error("ABORT: " + m); process.exit(1); };
const sol = (l) => `${(Number(l) / LAMPORTS_PER_SOL).toLocaleString("en-US", { maximumFractionDigits: 9 })} SOL`;
const pct = (bps) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const big = (x) => BigInt(x.toString());
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const lamportsOf = (s) => {
  if (!/^\d+(\.\d{1,9})?$/.test(s)) die(`invalid amount: ${s}`);
  const [i, f = ""] = s.split(".");
  return BigInt(i) * 1_000_000_000n + BigInt((f + "000000000").slice(0, 9));
};
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const VALUED = new Set(["--signer", "--spill", "--so", "--payer"]);
const pos = argv.filter((a, i) => !a.startsWith("--") && !VALUED.has(argv[i - 1]));

if (!LOCAL && (await conn.getGenesisHash()) !== MAINNET_GENESIS) die("the RPC is not mainnet");

// ------------------------------------------------------------------ reading
async function readConfig() {
  const a = await conn.getAccountInfo(CONFIG);
  if (!a) die("config not found");
  const d = a.data;
  return {
    admin: new PublicKey(d.subarray(4, 36)), destination: new PublicKey(d.subarray(36, 68)),
    createFee: d.readBigUInt64LE(68), commissionBps: d.readUInt16LE(76), withdrawFeeBps: d.readUInt16LE(78), cap: d.readBigUInt64LE(80),
  };
}
async function readMultisig() {
  return multisig.accounts.Multisig.fromAccountAddress(conn, MS);
}
const capText = (c) => (c === U64_MAX ? "unlimited" : sol(c));

/** Decodes a vault instruction; `danger` as soon as it is not recognized or not compliant. */
async function decode(programId, keys, data) {
  const d = Buffer.from(data);
  if (programId.equals(PROGRAM)) {
    const tag = d[0];
    const accountsOk = (n) => keys.length === n && keys[0].equals(VAULT);
    if (tag === TAG.SET_FEES && d.length === 13 && accountsOk(2) && keys[1].equals(CONFIG)) {
      const create = d.readBigUInt64LE(1), com = d.readUInt16LE(9), wd = d.readUInt16LE(11);
      return { text: `SafeVaultQ set_fees: create ${sol(create)}, commission ${pct(com)}, withdraw ${pct(wd)}`, danger: false };
    }
    if (tag === TAG.SET_DEPOSIT_CAP && d.length === 9 && accountsOk(2) && keys[1].equals(CONFIG)) {
      return { text: `SafeVaultQ set_deposit_cap: per-vault cap ${capText(d.readBigUInt64LE(1))}`, danger: false };
    }
    if (tag === TAG.WITHDRAW_TREASURY && d.length === 9 && accountsOk(4) && keys[1].equals(CONFIG) && keys[2].equals(TREASURY) && keys[3].equals(VAULT)) {
      return { text: `SafeVaultQ withdraw_treasury: ${sol(d.readBigUInt64LE(1))} from the treasury to the multisig vault`, danger: false };
    }
    return { text: `SafeVaultQ: UNRECOGNIZED instruction (tag ${tag}, ${keys.length} accounts)`, danger: true };
  }
  if (programId.equals(LOADER) && d.length === 4 && d.readUInt32LE(0) === 3) {
    const [pd, prog, buffer, spill, , , auth] = keys;
    if (!pd?.equals(PROGRAM_DATA) || !prog?.equals(PROGRAM) || !auth?.equals(VAULT)) return { text: "Loader: upgrade of ANOTHER program or with another authority", danger: true };
    const b = await conn.getAccountInfo(buffer);
    if (!b) return { text: `Program upgrade from buffer ${buffer.toBase58()}: buffer NOT FOUND`, danger: true };
    const bytes = b.data.subarray(37);
    const authOk = b.data.readUInt32LE(0) === 1 && b.data[4] === 1 && new PublicKey(b.data.subarray(5, 37)).equals(VAULT);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const so = flag("--so") ?? SO_DEFAULT;
    const local = existsSync(so) ? createHash("sha256").update(readFileSync(so)).digest("hex") : null;
    const same = local === hash;
    return {
      text: `Program upgrade ${PROGRAM.toBase58()}\n      buffer ${buffer.toBase58()} (${bytes.length} bytes, sha256 ${hash})\n      ` +
        `buffer authority = vault: ${authOk ? "yes" : "NO"} · rent returned to ${spill.toBase58()}\n      ` +
        (local ? `local binary ${so}: ${same ? "IDENTICAL" : "DIFFERENT (sha256 " + local + ")"}` : `no local binary to compare (${so})`),
      danger: !authOk || (local !== null && !same),
    };
  }
  return { text: `Unknown program ${programId.toBase58()}: DO NOT APPROVE without knowing why`, danger: true };
}

async function proposalInfo(index) {
  const [txPda] = multisig.getTransactionPda({ multisigPda: MS, index });
  const [propPda] = multisig.getProposalPda({ multisigPda: MS, transactionIndex: index });
  const [txAcc, propAcc] = await Promise.all([conn.getAccountInfo(txPda), conn.getAccountInfo(propPda)]);
  if (!txAcc) return null;
  const tx = multisig.accounts.VaultTransaction.fromAccountInfo(txAcc)[0];
  const prop = propAcc ? multisig.accounts.Proposal.fromAccountInfo(propAcc)[0] : null;
  const m = tx.message;
  if (m.addressTableLookups.length) return { index, prop, lines: [{ text: "uses address lookup tables: decoding refused", danger: true }] };
  const lines = [];
  for (const ix of m.instructions) {
    const keys = [...ix.accountIndexes].map((k) => m.accountKeys[k]);
    lines.push(await decode(m.accountKeys[ix.programIdIndex], keys, ix.data));
  }
  return { index, prop, lines, vaultIndex: tx.vaultIndex };
}

function statusText(prop, ms) {
  if (!prop) return "draft (no proposal)";
  const k = prop.status.__kind;
  const votes = `${prop.approved.length}/${ms.threshold} approvals${prop.rejected.length ? `, ${prop.rejected.length} rejection(s)` : ""}`;
  if (k === "Approved") {
    const at = Number(prop.status.timestamp) + ms.timeLock;
    const left = at - Math.floor(Date.now() / 1000);
    return `${votes} · executable ${left <= 0 ? "NOW" : `on ${new Date(at * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC (in ${(left / 86400).toFixed(1)} d)`}`;
  }
  return `${k}${k === "Active" ? ` · ${votes}` : ""}`;
}

async function show(index, ms) {
  const p = await proposalInfo(index);
  if (!p) return console.log(`#${index}: no transaction`);
  console.log(`#${index} · ${statusText(p.prop, ms)}${p.vaultIndex !== 0 ? ` · VAULT ${p.vaultIndex} (unexpected)` : ""}`);
  const done = ["Executed", "Cancelled", "Rejected"].includes(p.prop?.status.__kind);
  if (done) {
    // already executed or abandoned: content shown for reference (the buffer of an executed upgrade no longer exists)
    for (const l of p.lines) console.log(`   · ${l.text}`);
    return { ...p, bad: true };
  }
  for (const l of p.lines) console.log(`   ${l.danger ? "✗ DANGER" : "✓"} ${l.text}`);
  const bad = p.vaultIndex !== 0 || p.lines.some((l) => l.danger);
  console.log(bad ? "   VERDICT: DO NOT APPROVE" : "   verdict: content recognized, compliant");
  return { ...p, bad };
}

// ------------------------------------------------------------------ signing
async function signer(spec) {
  if (!spec) die("--signer missing (ledger, ledger:<path> or key file)");
  if (spec === "ledger" || spec.startsWith("ledger:")) {
    const path = spec.startsWith("ledger:") ? spec.slice(7) : "44'/501'/0'/0'";
    const { default: TransportNodeHid } = require("@ledgerhq/hw-transport-node-hid");
    const { default: Solana } = require("@ledgerhq/hw-app-solana");
    const app = new Solana(await TransportNodeHid.create());
    const publicKey = new PublicKey((await app.getAddress(path)).address);
    return {
      publicKey, label: `Ledger ${path}`,
      sign: async (tx) => {
        console.log("   → confirm on the Ledger (the Solana app must allow blind signing)");
        const { signature } = await app.signTransaction(path, tx.serializeMessage());
        tx.addSignature(publicKey, Buffer.from(signature));
      },
    };
  }
  if (!LOCAL) die("file key refused on mainnet: members sign on Ledger");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(spec, "utf8"))));
  return { publicKey: kp.publicKey, label: spec, sign: async (tx) => tx.partialSign(kp) };
}
async function send(s, instructions, what) {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = s.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  console.log(`   signature requested from ${s.label} (${s.publicKey.toBase58()}): ${what}`);
  await s.sign(tx);
  const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
  const r = await conn.confirmTransaction(sig, "confirmed");
  if (r.value.err) die(`${what}: ${JSON.stringify(r.value.err)}`);
  console.log(`   ✓ ${what} · ${sig}`);
  return sig;
}
async function confirm(question) {
  if (argv.includes("--yes")) return;
  if (!process.stdin.isTTY) die("confirmation required: rerun in a terminal, or add --yes");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(`${question} Type "yes" to continue: `);
  rl.close();
  if (a.trim().toLowerCase() !== "yes") die("cancelled");
}
async function requireMember(s, ms) {
  if (!ms.members.some((m) => m.key.equals(s.publicKey))) die(`${s.publicKey.toBase58()} is not a member of the multisig (try ledger-find)`);
}

// ------------------------------------------------------------------ proposals
async function buildProposal(kind, args) {
  const c = await readConfig();
  if (!c.admin.equals(VAULT)) die("the config admin is not the multisig vault");
  if (kind === "fees") {
    if (args.length !== 3) die("propose fees <create SOL> <commission bps> <withdraw bps>");
    const create = lamportsOf(args[0]), com = Number(args[1]), wd = Number(args[2]);
    if (!Number.isInteger(com) || !Number.isInteger(wd) || com < 0 || wd < 0) die("integer bps expected");
    if (create > MAX_CREATE_FEE || com > MAX_COMMISSION_BPS || wd > MAX_WITHDRAW_FEE_BPS) die("above the program caps (0.5 SOL, 20%, 1%)");
    console.log(`Before: create ${sol(c.createFee)}, commission ${pct(c.commissionBps)}, withdraw ${pct(c.withdrawFeeBps)}`);
    console.log(`After: create ${sol(create)}, commission ${pct(com)}, withdraw ${pct(wd)}`);
    if (com > c.commissionBps) console.log("  note: a higher commission does not affect existing stakes (the program keeps the lower one)");
    return [new TransactionInstruction({
      programId: PROGRAM, data: Buffer.concat([Buffer.from([TAG.SET_FEES]), u64(create), u16(com), u16(wd)]),
      keys: [{ pubkey: VAULT, isSigner: true, isWritable: false }, { pubkey: CONFIG, isSigner: false, isWritable: true }],
    })];
  }
  if (kind === "cap") {
    if (args.length !== 1) die("propose cap <SOL|unlimited>");
    const cap = args[0] === "unlimited" ? U64_MAX : lamportsOf(args[0]);
    console.log(`Per-vault deposit cap: ${capText(c.cap)} → ${capText(cap)}`);
    if (cap > c.cap) console.log("  warning: raising the cap increases what each vault can lose in case of a bug");
    return [new TransactionInstruction({
      programId: PROGRAM, data: Buffer.concat([Buffer.from([TAG.SET_DEPOSIT_CAP]), u64(cap)]),
      keys: [{ pubkey: VAULT, isSigner: true, isWritable: false }, { pubkey: CONFIG, isSigner: false, isWritable: true }],
    })];
  }
  if (kind === "collect") {
    const t = await conn.getAccountInfo(TREASURY);
    const floor = BigInt(await conn.getMinimumBalanceForRentExemption(t.data.length));
    const free = BigInt(t.lamports) - floor;
    const amount = !args[0] || args[0] === "all" ? free : lamportsOf(args[0]);
    if (amount <= 0n || amount > free) die(`impossible amount: ${sol(free)} available in the treasury (rent kept)`);
    if (!c.destination.equals(VAULT)) die("the treasury destination is not the multisig vault");
    console.log(`Collect: ${sol(amount)} from the treasury (${sol(free)} available) to the vault ${VAULT.toBase58()}`);
    console.log("  note: the amount is fixed now; fees collected during the 7 days will remain for the next collection");
    return [new TransactionInstruction({
      programId: PROGRAM, data: Buffer.concat([Buffer.from([TAG.WITHDRAW_TREASURY]), u64(amount)]),
      keys: [
        { pubkey: VAULT, isSigner: true, isWritable: false }, { pubkey: CONFIG, isSigner: false, isWritable: false },
        { pubkey: TREASURY, isSigner: false, isWritable: true }, { pubkey: VAULT, isSigner: false, isWritable: true },
      ],
    })];
  }
  if (kind === "upgrade") {
    if (args.length !== 1) die("propose upgrade <buffer>");
    const buffer = new PublicKey(args[0]);
    const spill = new PublicKey(flag("--spill") ?? VAULT.toBase58());
    return [new TransactionInstruction({
      programId: LOADER, data: Buffer.from([3, 0, 0, 0]),
      keys: [
        { pubkey: PROGRAM_DATA, isSigner: false, isWritable: true }, { pubkey: PROGRAM, isSigner: false, isWritable: true },
        { pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: spill, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false }, { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: VAULT, isSigner: true, isWritable: false },
      ],
    })];
  }
  die("propose fees | cap | collect | upgrade");
}

/** Simulates the instructions as if the vault signed them (without verifying signatures). */
async function simulate(instructions, ms) {
  // simulated fee payer: a funded member (the vault may be empty); the vault remains the signer
  const funded = [];
  for (const k of [VAULT, ...ms.members.map((m) => m.key)]) if ((await conn.getBalance(k)) > 10_000) funded.push(k);
  if (!funded.length) die("no funded account to pay for the simulation");
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: funded[0], recentBlockhash: blockhash, instructions }).compileToV0Message();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  if (r.value.err) {
    console.log((r.value.logs ?? []).map((l) => "   | " + l).join("\n"));
    die(`the simulation fails: ${JSON.stringify(r.value.err)}`);
  }
  console.log(`   ✓ simulation succeeded as the vault (${r.value.unitsConsumed} CU)`);
}

// ------------------------------------------------------------------ commands
const cmd = pos[0] ?? "status";
const ms = await readMultisig();

if (cmd === "status") {
  const c = await readConfig();
  const idx = big(ms.transactionIndex), stale = big(ms.staleTransactionIndex);
  console.log(`multisig ${MS.toBase58()} · ${ms.threshold}/${ms.members.length} · time lock ${ms.timeLock / 86400} d · config ${ms.configAuthority.equals(PublicKey.default) ? "by vote only" : "AUTHORITY " + ms.configAuthority.toBase58()}`);
  console.log(`members  ${ms.members.map((m) => m.key.toBase58()).join(" ")}`);
  console.log(`vault    ${VAULT.toBase58()} · ${sol(await conn.getBalance(VAULT))}`);
  const pd = await conn.getAccountInfo(PROGRAM_DATA);
  const auth = pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
  console.log(`program  ${PROGRAM.toBase58()} · upgrade authority ${auth ? (auth.equals(VAULT) ? "= vault" : "OTHER: " + auth.toBase58()) : "none (immutable)"}`);
  console.log(`config   admin ${c.admin.equals(VAULT) ? "= vault" : c.admin.toBase58()} · create ${sol(c.createFee)} · commission ${pct(c.commissionBps)} · withdraw ${pct(c.withdrawFeeBps)} · cap ${capText(c.cap)}`);
  const t = await conn.getAccountInfo(TREASURY);
  console.log(`treasury ${sol(BigInt(t.lamports) - BigInt(await conn.getMinimumBalanceForRentExemption(t.data.length)))} to collect`);
  console.log(`proposals: ${idx} in total${stale ? ` (≤ #${stale} stale)` : ""}`);
  for (let i = idx; i >= 1n && i > idx - 10n; i--) await show(i, ms);
} else if (cmd === "show") {
  await show(BigInt(pos[1] ?? die("show <n>")), ms);
} else if (cmd === "ledger-find") {
  const { default: TransportNodeHid } = require("@ledgerhq/hw-transport-node-hid");
  const { default: Solana } = require("@ledgerhq/hw-app-solana");
  const app = new Solana(await TransportNodeHid.create());
  const paths = ["44'/501'", ...[0, 1, 2, 3, 4].flatMap((n) => [`44'/501'/${n}'`, `44'/501'/${n}'/0'`])];
  for (const p of paths) {
    const a = new PublicKey((await app.getAddress(p)).address);
    const hit = ms.members.some((m) => m.key.equals(a));
    console.log(`${hit ? "MEMBER →" : "        "} ${p.padEnd(16)} ${a.toBase58()}`);
  }
} else if (cmd === "propose") {
  const kind = pos[1];
  const instructions = await buildProposal(kind, pos.slice(2));
  await simulate(instructions, ms);
  if (argv.includes("--simulate")) process.exit(0);
  const s = await signer(flag("--signer"));
  await requireMember(s, ms);
  const index = big(ms.transactionIndex) + 1n;
  await confirm(`Create proposal #${index} (${kind}) and approve it with ${s.publicKey.toBase58()}?`);
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const transactionMessage = new TransactionMessage({ payerKey: VAULT, recentBlockhash: blockhash, instructions });
  await send(s, [
    multisig.instructions.vaultTransactionCreate({ multisigPda: MS, transactionIndex: index, creator: s.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage, memo: `safevaultq ${kind}` }),
    multisig.instructions.proposalCreate({ multisigPda: MS, transactionIndex: index, creator: s.publicKey }),
    multisig.instructions.proposalApprove({ multisigPda: MS, transactionIndex: index, member: s.publicKey }),
  ], `proposal #${index} created and approved (1/${ms.threshold})`);
  const after = await show(index, await readMultisig());
  if (after.bad) die("the created proposal does not match: reject it");
  console.log(`Next: a second member reads "show ${index}" then "approve ${index}"; after ${ms.timeLock / 86400} days, "execute ${index}".`);
} else if (cmd === "approve" || cmd === "reject") {
  const index = BigInt(pos[1] ?? die(`${cmd} <n>`));
  const p = await show(index, ms);
  if (!p.prop || p.prop.status.__kind !== "Active") die("this proposal is not awaiting a vote");
  if (cmd === "approve" && p.bad) die("non-compliant content: approval refused by the script");
  const s = await signer(flag("--signer"));
  await requireMember(s, ms);
  if (p.prop.approved.some((k) => k.equals(s.publicKey)) || p.prop.rejected.some((k) => k.equals(s.publicKey))) die("this member has already voted");
  await confirm(`${cmd === "approve" ? "Approve" : "Reject"} #${index} with ${s.publicKey.toBase58()}?`);
  const ix = cmd === "approve"
    ? multisig.instructions.proposalApprove({ multisigPda: MS, transactionIndex: index, member: s.publicKey })
    : multisig.instructions.proposalReject({ multisigPda: MS, transactionIndex: index, member: s.publicKey });
  await send(s, [ix], `#${index} ${cmd === "approve" ? "approved" : "rejected"}`);
  await show(index, await readMultisig());
} else if (cmd === "execute") {
  const index = BigInt(pos[1] ?? die("execute <n>"));
  const p = await show(index, ms);
  if (p.bad) die("non-compliant content: execution refused by the script");
  if (p.prop?.status.__kind !== "Approved") die("not approved yet");
  const at = Number(p.prop.status.timestamp) + ms.timeLock;
  if (Math.floor(Date.now() / 1000) < at) die(`time lock running: executable on ${new Date(at * 1000).toISOString()}`);
  const s = await signer(flag("--signer"));
  await requireMember(s, ms);
  await confirm(`Execute #${index}?`);
  const { instruction, lookupTableAccounts } = await multisig.instructions.vaultTransactionExecute({ connection: conn, multisigPda: MS, transactionIndex: index, member: s.publicKey });
  if (lookupTableAccounts.length) die("address lookup tables not supported");
  await send(s, [instruction], `#${index} executed`);
  await show(index, await readMultisig());
  const c = await readConfig();
  console.log(`config now: create ${sol(c.createFee)} · commission ${pct(c.commissionBps)} · withdraw ${pct(c.withdrawFeeBps)} · cap ${capText(c.cap)}`);
} else if (cmd === "buffer") {
  const payer = flag("--payer") ?? die("buffer --payer <key.json>: pays the buffer rent, returned at upgrade");
  const so = flag("--so") ?? SO_DEFAULT;
  if (!existsSync(so)) die(`binary missing: ${so}`);
  const hash = createHash("sha256").update(readFileSync(so)).digest("hex");
  console.log(`binary ${so} · sha256 ${hash}`);
  await confirm("Write this binary into a buffer and hand the buffer to the vault?");
  const url = RPC;
  const out = execFileSync("solana", ["-u", url, "program", "write-buffer", "--keypair", payer, so], { encoding: "utf8" });
  const buffer = out.match(/Buffer: (\S+)/)?.[1] ?? die("buffer address not found: " + out);
  execFileSync("solana", ["-u", url, "program", "set-buffer-authority", buffer, "--keypair", payer, "--buffer-authority", payer, "--new-buffer-authority", VAULT.toBase58()], { encoding: "utf8" });
  const b = await conn.getAccountInfo(new PublicKey(buffer), "confirmed");
  const same = createHash("sha256").update(b.data.subarray(37)).digest("hex") === hash;
  const authOk = new PublicKey(b.data.subarray(5, 37)).equals(VAULT);
  if (!same || !authOk) die(`buffer ${buffer} non-compliant (content ${same}, authority ${authOk})`);
  console.log(`✓ buffer ${buffer}: content identical to the binary, authority = vault`);
  console.log(`Next: node mainnet-propose.mjs propose upgrade ${buffer} --signer ledger`);
} else {
  die("unknown command: status | show | ledger-find | propose | approve | reject | execute | buffer");
}
process.exit(0);
