// Rehearsal of the mainnet procedure on a local validator where Squads v4 and its
// config are cloned from mainnet. Nothing here touches devnet or mainnet.
//
//  1. 2-of-3 multisig with a time lock (TIMELOCK seconds); its vault (vault 0) will be admin AND upgrade authority;
//  2. program deployment with a temporary key, init_config (admin = vault), authority transfer;
//  3. the temporary key can no longer do anything;
//  4. program upgrade by the multisig: 1 approval is not enough, execution refused before the time lock,
//     accepted after;
//  5. deposit cap change (admin) by the multisig, same flow.
//
// Usage: RPC=http://127.0.0.1:18899 DIR=<keys folder> SO=<binary> TIMELOCK=20 node rehearsal.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage,
  SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY, LAMPORTS_PER_SOL, sendAndConfirmTransaction, Transaction,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";

const RPC = process.env.RPC ?? "http://127.0.0.1:18899";
const DIR = process.env.DIR;
const SO = process.env.SO;
const TIMELOCK = Number(process.env.TIMELOCK ?? 20);
if (!DIR || !SO) throw new Error("DIR and SO required");
if (!RPC.includes("127.0.0.1")) throw new Error("rehearsal: local validator only");

const conn = new Connection(RPC, "confirmed");
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const keyFile = (n) => `${DIR}/${n}.json`;
const key = (n) => {
  if (!existsSync(keyFile(n))) writeFileSync(keyFile(n), JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyFile(n), "utf8"))));
};
const cli = (...args) => execFileSync("solana", ["-u", RPC, ...args], { encoding: "utf8" }).trim();
const check = (cond, msg) => {
  if (!cond) throw new Error("FAILED: " + msg);
  console.log("  ✓", msg);
};
const fails = async (p, re, msg) => {
  try {
    await p;
  } catch (e) {
    const s = String(e?.message ?? e) + JSON.stringify(e?.logs ?? e?.transactionLogs ?? "");
    return check(re.test(s), `${msg} (refused: ${s.match(re)?.[0]})`);
  }
  throw new Error("FAILED: should have been refused: " + msg);
};

const faucet = key("faucet");
const temp = key("temp-deployer");
const members = [key("member-1"), key("member-2"), key("member-3")];
const program = key("program");
for (const k of [temp, ...members]) {
  const sig = await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
}

// ---- 1. multisig
console.log("1. 2-of-3 multisig, time lock", TIMELOCK, "s");
const createKey = Keypair.generate();
const [msPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
const [vault] = multisig.getVaultPda({ multisigPda: msPda, index: 0 });
const [cfgPda] = multisig.getProgramConfigPda({});
const squadsTreasury = (await multisig.accounts.ProgramConfig.fromAccountAddress(conn, cfgPda)).treasury;
const createSig = await multisig.rpc.multisigCreateV2({
  connection: conn, treasury: squadsTreasury, createKey, creator: members[0], multisigPda: msPda,
  configAuthority: null, threshold: 2, timeLock: TIMELOCK, rentCollector: null,
  members: members.map((m) => ({ key: m.publicKey, permissions: multisig.types.Permissions.all() })),
  sendOptions: { skipPreflight: false },
});
await conn.confirmTransaction(createSig, "confirmed"); // Squads rpc: returns as soon as the tx is sent
const ms = await multisig.accounts.Multisig.fromAccountAddress(conn, msPda);
check(ms.threshold === 2 && ms.members.length === 3 && ms.timeLock === TIMELOCK && ms.configAuthority.equals(PublicKey.default), "multisig created: 2/3, time lock, no config authority (member changes by vote only)");
console.log("  multisig", msPda.toBase58(), "vault", vault.toBase58());

// ---- 2. deployment + init_config + authority transfer
console.log("2. deployment with the temporary key, init_config, authority transfer");
cli("program", "deploy", "--keypair", keyFile("temp-deployer"), "--upgrade-authority", keyFile("temp-deployer"), "--program-id", keyFile("program"), SO);
// A deployed program is executable only from the next slot.
await new Promise((r) => setTimeout(r, 2000));
const [programData] = PublicKey.findProgramAddressSync([program.publicKey.toBuffer()], LOADER);
const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.publicKey);
const [treasury] = PublicKey.findProgramAddressSync([Buffer.from("treasury")], program.publicKey);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const CAP = 100n * BigInt(LAMPORTS_PER_SOL);
const init = new TransactionInstruction({
  programId: program.publicKey,
  data: Buffer.concat([Buffer.from([0]), vault.toBuffer(), vault.toBuffer(), u64(LAMPORTS_PER_SOL / 10), u16(1000), u16(20), u64(CAP)]),
  keys: [
    { pubkey: temp.publicKey, isSigner: true, isWritable: true },
    { pubkey: temp.publicKey, isSigner: true, isWritable: false },
    { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: treasury, isSigner: false, isWritable: true },
    { pubkey: programData, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ],
});
await sendAndConfirmTransaction(conn, new Transaction().add(init), [temp]);
const cfgData = (await conn.getAccountInfo(config)).data;
check(new PublicKey(cfgData.subarray(4, 36)).equals(vault), "config: admin = multisig vault");
check(new PublicKey(cfgData.subarray(36, 68)).equals(vault), "config: treasury destination = multisig vault");
cli("program", "set-upgrade-authority", program.publicKey.toBase58(), "--keypair", keyFile("temp-deployer"), "--upgrade-authority", keyFile("temp-deployer"), "--new-upgrade-authority", vault.toBase58(), "--skip-new-upgrade-authority-signer-check");
// ProgramData: state u32 | slot u64 | option u8 | authority 32
const pdAuthority = async () => {
  const d = (await conn.getAccountInfo(programData)).data;
  return { slot: d.readBigUInt64LE(4), authority: d[12] === 1 ? new PublicKey(d.subarray(13, 45)) : null };
};
check((await pdAuthority()).authority?.equals(vault), "upgrade authority = multisig vault");

// ---- 3. the temporary key can no longer do anything
console.log("3. the temporary key can no longer do anything");
let refused = false;
try {
  cli("program", "deploy", "--keypair", keyFile("temp-deployer"), "--upgrade-authority", keyFile("temp-deployer"), "--program-id", keyFile("program"), SO);
} catch {
  refused = true;
}
check(refused, "upgrade with the old key refused");
const setCap = (cap) => new TransactionInstruction({
  programId: program.publicKey, data: Buffer.concat([Buffer.from([14]), u64(cap)]),
  keys: [{ pubkey: temp.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
});
await fails(sendAndConfirmTransaction(conn, new Transaction().add(setCap(0n)), [temp]), /custom program error: 0x[0-9a-f]+|Unauthorized|0x/, "admin setting with the old key refused");

// ---- helper: propose, vote, execute a vault transaction
// Squads rpc functions return the signature as soon as it is sent: wait for confirmation.
const confirmed = async (p) => {
  const sig = await p;
  const r = await conn.confirmTransaction(sig, "confirmed");
  if (r.value.err) throw new Error(JSON.stringify(r.value.err));
  return sig;
};
let index = 0n;
async function through(label, instructions) {
  index += 1n;
  const { blockhash } = await conn.getLatestBlockhash();
  const transactionMessage = new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions });
  await confirmed(multisig.rpc.vaultTransactionCreate({ connection: conn, feePayer: members[0], multisigPda: msPda, transactionIndex: index, creator: members[0].publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage }));
  await confirmed(multisig.rpc.proposalCreate({ connection: conn, feePayer: members[0], creator: members[0], multisigPda: msPda, transactionIndex: index }));
  await confirmed(multisig.rpc.proposalApprove({ connection: conn, feePayer: members[0], member: members[0], multisigPda: msPda, transactionIndex: index }));
  const exec = () => confirmed(multisig.rpc.vaultTransactionExecute({ connection: conn, feePayer: members[1], multisigPda: msPda, transactionIndex: index, member: members[1].publicKey }));
  await fails(exec(), /InvalidProposalStatus|0x[0-9a-f]+/, `${label}: 1 approval out of 3 is not enough`);
  await confirmed(multisig.rpc.proposalApprove({ connection: conn, feePayer: members[1], member: members[1], multisigPda: msPda, transactionIndex: index }));
  await fails(exec(), /TimeLockNotReleased|0x1776|0x17[0-9a-f]{2}/, `${label}: execution refused before the time lock ends`);
  console.log(`  ... waiting for the time lock (${TIMELOCK} s)`);
  await new Promise((r) => setTimeout(r, (TIMELOCK + 3) * 1000));
  await exec();
  check(true, `${label}: executed after 2 approvals and the time lock`);
}

// ---- 4. program upgrade by the multisig
console.log("4. program upgrade by the multisig");
const buffer = cli("program", "write-buffer", "--keypair", keyFile("member-1"), SO).match(/Buffer: (\S+)/)[1];
cli("program", "set-buffer-authority", buffer, "--keypair", keyFile("member-1"), "--buffer-authority", keyFile("member-1"), "--new-buffer-authority", vault.toBase58());
const before = (await pdAuthority()).slot;
const upgrade = new TransactionInstruction({
  programId: LOADER, data: Buffer.from([3, 0, 0, 0]),
  keys: [
    { pubkey: programData, isSigner: false, isWritable: true },
    { pubkey: program.publicKey, isSigner: false, isWritable: true },
    { pubkey: new PublicKey(buffer), isSigner: false, isWritable: true },
    { pubkey: members[0].publicKey, isSigner: false, isWritable: true }, // buffer rent returned
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: vault, isSigner: true, isWritable: false },
  ],
});
await through("upgrade", [upgrade]);
const after = await pdAuthority();
check(after.slot > before && after.authority?.equals(vault), "program redeployed, authority still the vault");

// ---- 5. admin setting by the multisig
console.log("5. admin setting (deposit cap) by the multisig");
const capIx = setCap(50n * BigInt(LAMPORTS_PER_SOL));
capIx.keys[0].pubkey = vault;
await through("cap 50 SOL", [capIx]);
const cap = (await conn.getAccountInfo(config)).data.readBigUInt64LE(80);
check(cap === 50n * BigInt(LAMPORTS_PER_SOL), "deposit cap set to 50 SOL by the multisig vault");

console.log("REHEARSAL OK - multisig", msPda.toBase58(), "program", program.publicKey.toBase58());
