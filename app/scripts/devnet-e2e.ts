// Full flow on DEVNET through the SDK, with a test wallet (devnet/e2e-owner.json, funded by the deploy key).
// Creates a vault, deposits, withdraws, rotates the key, withdraws with the new key, stakes 1 SOL then deactivates it.
// Getting the stake back (reclaim) is only possible at the next epoch: use `--reclaim` to do it later.
// Usage: mise exec -- node scripts/devnet-e2e.ts [--reclaim]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createSolanaRpcSubscriptions,
  createTransactionMessage, generateKeyPairSigner, getSignatureFromTransaction, pipe, address, AccountRole,
  createKeyPairSignerFromPrivateKeyBytes, createDefaultRpcTransport, createSolanaRpcFromTransport,
  sendAndConfirmTransactionFactory, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, type Instruction, type KeyPairSigner,
} from "@solana/kit";
import {
  cluster, rpcSource, VaultClient, LeafGuard, MemoryLeafStore, PqKey, newMnemonic, seedFromMnemonic,
  prepareCreateVault, prepareDeposit, prepareAction, prepareRotate, prepareReclaim, vaultKeyMatches, type Step,
  prepareSetRecovery, prepareStartRecovery, prepareCancelRecovery, trustedLeaves, RECOVERY_DELAY_SECS,
} from "../../sdk/src/index.ts";

const SOL = 1_000_000_000n;
// Public devnet RPC: rate limit (429) → retry with increasing backoff.
const baseTransport = createDefaultRpcTransport({ url: "https://api.devnet.solana.com" });
const transport = (async (req: Parameters<typeof baseTransport>[0]) => {
  for (let i = 0; ; i++) {
    try {
      return await baseTransport(req);
    } catch (e) {
      if (i >= 8 || !String((e as Error)?.message).includes("429")) throw e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** Math.min(i, 4)));
    }
  }
}) as typeof baseTransport;
const rpc = createSolanaRpcFromTransport(transport);
const rpcSubscriptions = createSolanaRpcSubscriptions("wss://api.devnet.solana.com");
const send = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });
const load = async (f: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const programId = (await load("../devnet/program-id.json")).address;
const c = cluster("devnet", programId);
const client = new VaultClient(rpcSource(rpc), c);
await client.checkCluster();

async function tx(payer: KeyPairSigner, ixs: Instruction[], label: string) {
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayerSigner(payer, m), (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m), (m) => appendTransactionMessageInstructions(ixs, m));
  const signed = await signTransactionMessageWithSigners(msg);
  await send(signed as never, { commitment: "confirmed" });
  console.log(`  ✓ ${label}  ${getSignatureFromTransaction(signed)}`);
}
const run = async (owner: KeyPairSigner, steps: Step[], what: string) => {
  for (const [i, s] of steps.entries()) await tx(owner, s.instructions, `${what} ${i + 1}/${steps.length} (${s.label})`);
};

// test state (devnet only, no value): wallet, phrase, vault
const STATE = "../devnet/e2e-state.json";
const st = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
if (!st.ownerSeed) st.ownerSeed = Array.from(crypto.getRandomValues(new Uint8Array(32)));
if (!st.phrase) st.phrase = newMnemonic();
const owner = await createKeyPairSignerFromPrivateKeyBytes(Uint8Array.from(st.ownerSeed));
const save = () => writeFileSync(STATE, JSON.stringify(st, null, 1), { mode: 0o600 });
const seed = seedFromMnemonic(st.phrase);
const guard = new LeafGuard(new MemoryLeafStore());
save();
console.log("owner", owner.address);

if (process.argv.includes("--reclaim")) {
  const v = (await client.vault(st.vault))!;
  for (const s of await client.stakes(v)) {
    console.log("stake", s.index, s.phase);
    if (s.phase === "inactive") await tx(owner, (await prepareReclaim(c, v, s.index)).instructions, `reclaim slot ${s.index}`);
  }
  console.log("vault", Number((await client.vault(st.vault))!.lamports) / 1e9, "SOL");
  process.exit(0);
}

// 1. fund the test wallet
const authority = await load("../devnet/authority.json");
if (!st.funded) {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true); // SystemInstruction::Transfer
  new DataView(data.buffer).setBigUint64(4, 3n * SOL, true);
  const transfer = { programAddress: address("11111111111111111111111111111111"), accounts: [{ address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority }, { address: owner.address, role: AccountRole.WRITABLE }], data } as Instruction;
  await tx(authority, [transfer], "fund test wallet 3 SOL");
  st.funded = true;
  save();
}

// 2. create the vault (2 tx) and 3. deposit: once only, the state is kept in devnet/e2e-state.json
st.done ??= [];
const step = async (name: string, f: () => Promise<void>) => {
  if (st.done.includes(name)) return console.log(`  (already done) ${name}`);
  await f();
  st.done.push(name);
  save();
};
await step("create", async () => {
  const config = await client.config();
  const vaultId = await client.nextVaultId(owner.address);
  const created = await prepareCreateVault({ cluster: c, owner: owner.address, vaultId, seed, guard, currentSlot: await client.slot(), config, bufferLeaves: [] });
  await run(owner, created.steps, "create vault");
  st.vault = created.vault;
});
let v = (await client.vault(st.vault))!;
const keyOf = () => PqKey.derive(seed, c, v.address, v.keyIndex);
console.log("  vault", v.address, "key matches phrase:", vaultKeyMatches(v, keyOf().publicKey));
await step("deposit", async () => tx(owner, (await prepareDeposit(c, owner.address, v.address, SOL + SOL / 4n)).instructions, "deposit 1.25 SOL"));

const act = async (input: Parameters<typeof prepareAction>[0]["action"], what: string) => {
  v = (await client.vault(v.address))!;
  const p = await prepareAction({ cluster: c, vault: v, key: keyOf(), guard, action: input, currentSlot: await client.slot(), config: await client.config(), bufferLeaves: trustedLeaves(await client.buffers(v.address), owner.address) });
  await run(owner, p.steps, `${what} (key #${v.keyIndex}, leaf ${p.leaf})`);
};
// 4. withdraw to a fresh address
const dest = st.dest ?? (st.dest = (await generateKeyPairSigner()).address);
save();
await step("withdraw", () => act({ kind: "withdraw", amount: SOL / 10n, destination: dest }, "withdraw 0.1 SOL"));
console.log("  destination balance", Number(await client.balance(dest)) / 1e9, "SOL (0.2% fee deducted)");

// 5. key rotation (3 tx), then withdraw with the new key
await step("rotate", async () => {
  v = (await client.vault(v.address))!;
  const rot = await prepareRotate({ cluster: c, vault: v, oldKey: keyOf(), seed, guard, currentSlot: await client.slot(), bufferLeaves: trustedLeaves(await client.buffers(v.address), owner.address) });
  await run(owner, rot.steps, "rotate key");
});
v = (await client.vault(v.address))!;
await step("withdraw-new-key", () => act({ kind: "withdraw", amount: SOL / 10n, destination: dest }, "withdraw with new key 0.1 SOL"));

// 6. stake 1 SOL to an active low-commission devnet validator, then deactivate
await step("stake", async () => {
  const { current } = await rpc.getVoteAccounts().send();
  const val = current.filter((x) => x.commission <= 10).sort((a, b) => Number(b.activatedStake - a.activatedStake))[0]!;
  await act({ kind: "stake", amount: SOL, vote: val.votePubkey }, `stake 1 SOL to ${val.votePubkey} (${val.commission}%)`);
  v = (await client.vault(v.address))!;
  console.log("  stakes", (await client.stakes(v)).map((s) => `${s.index}:${s.phase}`).join(" "));
});
await step("deactivate", () => act({ kind: "deactivate", index: 0 }, "deactivate stake 0"));
v = (await client.vault(v.address))!;
console.log("  stakes", (await client.stakes(v)).map((s) => `${s.index}:${s.phase}`).join(" "));
// 7. rescue phrase: turn on, request from another wallet, cancel with the 24 words alone
await step("rescue", async () => {
  const common = async (signer: string) => ({ cluster: c, guard, currentSlot: await client.slot(), bufferLeaves: trustedLeaves(await client.buffers(v.address), signer as never) });
  const rescueSeed = seedFromMnemonic(newMnemonic());
  v = (await client.vault(v.address))!;
  await run(owner, (await prepareSetRecovery({ ...(await common(owner.address)), vault: v, key: keyOf(), rescueSeed })).steps, "set rescue phrase");
  const heir = await generateKeyPairSigner();
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, SOL / 30n, true);
  await tx(authority, [{ programAddress: address("11111111111111111111111111111111"), accounts: [{ address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority }, { address: heir.address, role: AccountRole.WRITABLE }], data } as Instruction], "fund heir 0.033 SOL");
  v = (await client.vault(v.address))!;
  const start = await prepareStartRecovery({ ...(await common(heir.address)), vault: v, rescueSeed, newSeed: seedFromMnemonic(newMnemonic()), newAuthority: heir.address });
  await run(heir, start.steps, "start rescue (heir)");
  v = (await client.vault(v.address))!;
  const now = await client.unixTime();
  const left = v.pending!.unlockAt - now;
  console.log("  pending for", heir.address, "unlock in", Number(left) / 3600, "h (cluster clock)");
  if (left > RECOVERY_DELAY_SECS || left < RECOVERY_DELAY_SECS - 600n) throw new Error("unexpected unlock time");
  const cancel = await prepareCancelRecovery({ ...(await common(owner.address)), vault: v, key: keyOf(), payer: owner.address });
  await run(owner, cancel.steps, "cancel rescue (24 words)");
  v = (await client.vault(v.address))!;
  if (v.pending || v.recovery) throw new Error("rescue not cleared");
  console.log("  cancelled; rescue phrase off; buffers left:", (await client.buffers(v.address)).length);
});
v = (await client.vault(v.address))!;
console.log("DONE vault", v.address, Number(v.lamports) / 1e9, "SOL, key #" + v.keyIndex, "next leaf", v.nextLeaf);
