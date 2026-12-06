/**
 * End to end: TypeScript SDK -> real program binary (localnet build) ->
 * real stake program, in LiteSVM (signed v0 transactions, several
 * instructions per transaction, as on the network).
 */
import { describe, expect, test } from "vitest";
import { generateKeyPairSigner } from "@solana/kit";
import { Bench, SOL, LOCAL, PROGRAM_ID, BETA_CAP } from "./harness.ts";
import {
  LeafGuard,
  MemoryLeafStore,
  PqKey,
  RESTORE_SKIP,
  feeOf,
  newMnemonic,
  prepareAction,
  prepareCreateVault,
  prepareDeposit,
  prepareReclaim,
  prepareRotate,
  type ActionInput,
  seedFromMnemonic,
  stakePda,
  vaultKeyMatches,
  treasuryPda,
  programPdas,
  ix,
  UNLIMITED_DEPOSIT_CAP,
} from "../src/index.ts";
import { concat, u32le } from "../src/bytes.ts";

const seed = seedFromMnemonic(newMnemonic());

async function setup(deposit = 20n * SOL) {
  const b = await Bench.create();
  const owner = await b.funded(200n * SOL);
  const guard = new LeafGuard(new MemoryLeafStore());
  const config = await b.client.config();
  const c = await prepareCreateVault({ cluster: LOCAL, owner: owner.address, vaultId: 0n, seed, guard, currentSlot: await b.client.slot(), config, bufferLeaves: [] });
  b.allOk(await b.run(owner, c.steps, "create"));
  const dep = await prepareDeposit(LOCAL, owner.address, c.vault, deposit);
  b.ok(await b.send(owner, dep.instructions, "deposit"));
  const vault = async () => (await b.client.vault(c.vault))!;
  const act = async (action: ActionInput, key: PqKey = c.key) => {
    const p = await prepareAction({ cluster: LOCAL, vault: await vault(), key, guard, action, currentSlot: await b.client.slot(), config: await b.client.config(), bufferLeaves: (await b.client.buffers(c.vault)).map((x) => x.leaf) });
    return { p, results: await b.run(owner, p.steps, action.kind) };
  };
  const ctx = { b, owner, guard, key: c.key, vaultAddr: c.vault, vault, act };
  return ctx;
}

describe("vault lifecycle through the SDK", () => {
  test("create, deposit, withdraw, close", async () => {
    const t = await setup();
    const v = await t.vault();
    expect(v.status).toBe("open");
    expect(v.nextLeaf).toBe(1); // leaf 0 = proof of possession
    expect(vaultKeyMatches(v, PqKey.derive(seed, LOCAL, t.vaultAddr, 0).publicKey)).toBe(true);
    const [treasury] = await treasuryPda(PROGRAM_ID);
    const dest = (await generateKeyPairSigner()).address;
    const t0 = t.b.balance(treasury);
    const { results } = await t.act({ kind: "withdraw", amount: 5n * SOL, destination: dest });
    t.b.allOk(results);
    const fee = feeOf(5n * SOL, 20);
    expect(t.b.balance(dest)).toBe(5n * SOL - fee);
    expect(t.b.balance(treasury) - t0).toBe(fee);
    expect((await t.vault()).nonce).toBe(1n);
    t.b.allOk((await t.act({ kind: "close", destination: dest })).results);
    expect((await t.vault()).status).toBe("closed");
    expect(await t.b.client.buffers(t.vaultAddr)).toHaveLength(0); // buffers closed, rent returned
  });

  test("stake, deactivate, permissionless reclaim with exact commission", async () => {
    const t = await setup();
    const vote = await t.b.addVoteAccount();
    t.b.allOk((await t.act({ kind: "stake", amount: 4n * SOL, vote })).results);
    let v = await t.vault();
    expect(v.stakes).toHaveLength(1);
    const slot = v.stakes[0]!;
    const [stakeAcc] = await stakePda(PROGRAM_ID, t.vaultAddr, slot.generation);
    t.b.warpEpochs(2n);
    // rewards: the runtime credits the stake account
    const acc = t.b.svm.getAccount(stakeAcc);
    if (!acc.exists) throw new Error("stake account missing");
    const rewards = 123_456_789n;
    t.b.svm.setAccount({ ...acc, lamports: (acc.lamports + rewards) as never });
    expect((await t.b.client.stakes(await t.vault()))[0]!.phase).toBe("active");
    t.b.allOk((await t.act({ kind: "deactivate", index: slot.index })).results);
    expect((await t.b.client.stakes(await t.vault()))[0]!.phase).toBe("deactivating");
    t.b.warpEpochs(2n);
    expect((await t.b.client.stakes(await t.vault()))[0]!.phase).toBe("inactive");
    const stranger = await t.b.funded(SOL);
    const [treasury] = await treasuryPda(PROGRAM_ID);
    const t0 = t.b.balance(treasury);
    v = await t.vault();
    t.b.ok(await t.b.send(stranger, (await prepareReclaim(LOCAL, v, slot.index)).instructions, "reclaim"));
    expect(t.b.balance(treasury) - t0).toBe(feeOf(rewards, 1_000));
    expect((await t.vault()).stakes).toHaveLength(0);
  });

  test("stake deactivated in its own epoch is inactive at once and reclaimable (seen on devnet)", async () => {
    const t = await setup();
    const vote = await t.b.addVoteAccount();
    t.b.allOk((await t.act({ kind: "stake", amount: 2n * SOL, vote })).results);
    const slot = (await t.vault()).stakes[0]!;
    expect((await t.b.client.stakes(await t.vault()))[0]!.phase).toBe("activating");
    // same epoch: the stake never counted
    t.b.allOk((await t.act({ kind: "deactivate", index: slot.index })).results);
    expect((await t.b.client.stakes(await t.vault()))[0]!.phase).toBe("inactive");
    const before = (await t.vault()).lamports;
    const stranger = await t.b.funded(SOL);
    t.b.ok(await t.b.send(stranger, (await prepareReclaim(LOCAL, await t.vault(), slot.index)).instructions, "reclaim"));
    const after = await t.vault();
    expect(after.stakes).toHaveLength(0);
    expect(after.lamports - before).toBeGreaterThanOrEqual(2n * SOL); // full principal returned, no commission
  });

  test("deposit cap: 100 SOL per vault, stake counted, admin raises it", async () => {
    const t = await setup(20n * SOL);
    const cfg = await t.b.client.config();
    expect(cfg.depositCap).toBe(BETA_CAP);
    // 20 already there: exactly 80 more pass, 1 more lamport does not.
    t.b.ok(await t.b.send(t.owner, (await prepareDeposit(LOCAL, t.owner.address, t.vaultAddr, 80n * SOL)).instructions, "to cap"));
    expect(Bench.customError(await t.b.send(t.owner, (await prepareDeposit(LOCAL, t.owner.address, t.vaultAddr, 1n)).instructions, "above cap"))).toBe(31);
    // Staking does not free up room.
    const vote = await t.b.addVoteAccount();
    t.b.allOk((await t.act({ kind: "stake", amount: 10n * SOL, vote })).results);
    expect(Bench.customError(await t.b.send(t.owner, (await prepareDeposit(LOCAL, t.owner.address, t.vaultAddr, SOL)).instructions, "after stake"))).toBe(31);
    // The admin raises the cap: the deposit passes.
    const p = await programPdas(PROGRAM_ID);
    t.b.ok(await t.b.send(t.b.admin, [ix.setDepositCap(p, t.b.admin.address, UNLIMITED_DEPOSIT_CAP)], "raise"));
    t.b.ok(await t.b.send(t.owner, (await prepareDeposit(LOCAL, t.owner.address, t.vaultAddr, SOL)).instructions, "unlimited"));
  });

  test("rotation: old key stops working, new key works", async () => {
    const t = await setup();
    const p = await prepareRotate({ cluster: LOCAL, vault: await t.vault(), oldKey: t.key, seed, guard: t.guard, currentSlot: await t.b.client.slot(), bufferLeaves: [] });
    t.b.allOk(await t.b.run(t.owner, p.steps, "rotate"));
    const v = await t.vault();
    expect(v.keyIndex).toBe(1);
    const dest = (await generateKeyPairSigner()).address;
    await expect(t.act({ kind: "withdraw", amount: SOL, destination: dest }, t.key)).rejects.toThrow(/does not control/);
    t.b.allOk((await t.act({ kind: "withdraw", amount: SOL, destination: dest }, p.newKey)).results);
  });
});

describe("leaf guard against the real program", () => {
  test("an interrupted action is resent identically, a new action never reuses its leaf", async () => {
    const t = await setup();
    const dest = (await generateKeyPairSigner()).address;
    const v = await t.vault();
    const config = await t.b.client.config();
    const slot = await t.b.client.slot();
    const a = { cluster: LOCAL, vault: v, key: t.key, guard: t.guard, currentSlot: slot, config, bufferLeaves: [] as number[] };
    const p1 = await prepareAction({ ...a, action: { kind: "withdraw", amount: SOL, destination: dest } });
    // only the "write" tx goes through (the user closes the tab)
    t.b.ok(await t.b.send(t.owner, p1.steps[0]!.instructions));
    const buffers = (await t.b.client.buffers(t.vaultAddr)).map((x) => x.leaf);
    expect(buffers).toEqual([p1.leaf]);
    // same message: same leaf, same signature (identical resend)
    const again = await prepareAction({ ...a, action: { kind: "withdraw", amount: SOL, destination: dest }, bufferLeaves: buffers });
    expect(again.resent).toBe(true);
    expect(again.leaf).toBe(p1.leaf);
    // different message: next leaf, never the same
    const other = await prepareAction({ ...a, action: { kind: "withdraw", amount: 2n * SOL, destination: dest }, bufferLeaves: buffers });
    expect(other.resent).toBe(false);
    expect(other.leaf).toBeGreaterThan(p1.leaf);
    t.b.allOk(await t.b.run(t.owner, other.steps));
  });

  test("restoring on a new device skips leaves and sees on-chain buffers", async () => {
    const t = await setup();
    const dest = (await generateKeyPairSigner()).address;
    const p1 = await t.act({ kind: "withdraw", amount: SOL, destination: dest });
    t.b.allOk(p1.results);
    // "write" tx alone for a 2nd action, then the device is lost
    const v = await t.vault();
    const half = await prepareAction({ cluster: LOCAL, vault: v, key: t.key, guard: t.guard, action: { kind: "withdraw", amount: 3n * SOL, destination: dest }, currentSlot: await t.b.client.slot(), config: await t.b.client.config(), bufferLeaves: [] });
    t.b.ok(await t.b.send(t.owner, half.steps[0]!.instructions));
    const fresh = new LeafGuard(new MemoryLeafStore());
    const restoredKey = PqKey.derive(seedFromMnemonic(newMnemonic()), LOCAL, t.vaultAddr, 0);
    expect(vaultKeyMatches(v, restoredKey.publicKey)).toBe(false); // other seed: vault is not ours
    const key = PqKey.derive(seed, LOCAL, t.vaultAddr, 0);
    const bufferLeaves = (await t.b.client.buffers(t.vaultAddr)).map((x) => x.leaf);
    const p = await prepareAction({ cluster: LOCAL, vault: v, key, guard: fresh, action: { kind: "withdraw", amount: SOL, destination: dest }, currentSlot: await t.b.client.slot(), config: await t.b.client.config(), bufferLeaves });
    expect(p.leaf).toBeGreaterThan(half.leaf);
    expect(p.leaf).toBeGreaterThanOrEqual(v.nextLeaf + RESTORE_SKIP);
    t.b.allOk(await t.b.run(t.owner, p.steps));
  });

  test("ordinary actions stop at leaf 247 and leave the rotation reserve", async () => {
    const t = await setup();
    const store = new MemoryLeafStore();
    const guard = new LeafGuard(store);
    await store.update(LeafGuard.keyOf(t.key), () => ({ record: { lastUsed: 247 }, result: undefined }));
    const v = await t.vault();
    const base = { cluster: LOCAL, vault: v, key: t.key, guard, currentSlot: await t.b.client.slot(), config: await t.b.client.config(), bufferLeaves: [] };
    await expect(prepareAction({ ...base, action: { kind: "withdraw", amount: SOL, destination: t.owner.address } })).rejects.toThrow(/rotate/);
    const r = await prepareRotate({ cluster: LOCAL, vault: v, oldKey: t.key, seed, guard, currentSlot: await t.b.client.slot(), bufferLeaves: [] });
    expect(r.leaf).toBe(248);
    t.b.allOk(await t.b.run(t.owner, r.steps));
  });
});

describe("attacks the Rust harness could not express", () => {
  test("squatting the reclaimed stake address no longer blocks staking", async () => {
    const t = await setup();
    const vote = await t.b.addVoteAccount();
    t.b.allOk((await t.act({ kind: "stake", amount: 2n * SOL, vote })).results);
    const slot = (await t.vault()).stakes[0]!;
    t.b.allOk((await t.act({ kind: "deactivate", index: slot.index })).results);
    t.b.warpEpochs(2n);
    const attacker = await t.b.funded(SOL);
    const [old] = await stakePda(PROGRAM_ID, t.vaultAddr, slot.generation);
    const rent = t.b.svm.minimumBalanceForRentExemption(200n);
    // reclaim (permissionless) + rent transfer to the emptied address, in a single tx.
    // (An Initialize with the attacker's authorities fails on this runtime: the data of an
    // emptied account is zeroed within the transaction. The transfer alone is enough to squat.)
    const sys = { programAddress: "11111111111111111111111111111111", accounts: [{ address: attacker.address, role: 3 }, { address: old, role: 1 }], data: concat(u32le(2), new Uint8Array(new BigUint64Array([rent]).buffer)) };
    const v = await t.vault();
    t.b.ok(await t.b.send(attacker, [(await prepareReclaim(LOCAL, v, slot.index)).instructions[0]!, sys as never]));
    const squatted = t.b.svm.getAccount(old);
    expect(squatted.exists && squatted.programAddress).toBe("Stake11111111111111111111111111111111111111");
    // The slot stays usable: the next stake takes a fresh address.
    t.b.allOk((await t.act({ kind: "stake", amount: 2n * SOL, vote })).results);
    expect((await t.vault()).stakes[0]!.generation).toBe(1);
  });

  test("a prefunded stake address still works on a real runtime (CPI ordering)", async () => {
    const t = await setup();
    const vote = await t.b.addVoteAccount();
    const v = await t.vault();
    const [next] = await stakePda(PROGRAM_ID, t.vaultAddr, v.nextGeneration);
    const donor = await t.b.funded(SOL);
    t.b.ok(await t.b.send(donor, [{ programAddress: "11111111111111111111111111111111", accounts: [{ address: donor.address, role: 3 }, { address: next, role: 1 }], data: concat(u32le(2), new Uint8Array(new BigUint64Array([5_000_000n]).buffer)) } as never]));
    t.b.allOk((await t.act({ kind: "stake", amount: 2n * SOL, vote })).results);
    expect((await t.vault()).stakes[0]!.principal).toBe(t.b.balance(next));
  });

  test("someone else's wallet cannot use the vault even with the right seed", async () => {
    const t = await setup();
    const thief = await t.b.funded(10n * SOL);
    const v = await t.vault();
    const p = await prepareAction({ cluster: LOCAL, vault: v, key: t.key, guard: t.guard, action: { kind: "withdraw", amount: SOL, destination: thief.address }, currentSlot: await t.b.client.slot(), config: await t.b.client.config(), bufferLeaves: [] });
    // the thief replaces the owner with himself in the instructions
    const steps = p.steps.map((s) => ({ ...s, instructions: s.instructions.map((i) => ({ ...i, accounts: i.accounts?.map((a) => (a.address === t.owner.address ? { ...a, address: thief.address } : a)) })) }));
    const rs = await t.b.run(thief, steps as never);
    expect(rs.some((r) => Bench.customError(r) !== null)).toBe(true);
  });
});

test("every transaction fits in 1232 bytes", async () => {
  const t = await setup();
  const vote = await t.b.addVoteAccount();
  const dest = (await generateKeyPairSigner()).address;
  t.b.allOk((await t.act({ kind: "stake", amount: 2n * SOL, vote })).results);
  t.b.allOk((await t.act({ kind: "withdraw", amount: SOL, destination: dest })).results);
  const p = await prepareRotate({ cluster: LOCAL, vault: await t.vault(), oldKey: t.key, seed, guard: t.guard, currentSlot: await t.b.client.slot(), bufferLeaves: [] });
  t.b.allOk(await t.b.run(t.owner, p.steps, "rotate"));
  process.stderr.write(JSON.stringify(t.b.sizes) + "\n");
  for (const s of Object.values(t.b.sizes)) expect(s).toBeLessThanOrEqual(1232);
});

test("transactions still fit with a priority fee", async () => {
  const t = await setup();
  const dest = (await generateKeyPairSigner()).address;
  const p = await prepareAction({ cluster: LOCAL, vault: await t.vault(), key: t.key, guard: t.guard, action: { kind: "withdraw", amount: SOL, destination: dest }, currentSlot: await t.b.client.slot(), config: await t.b.client.config(), bufferLeaves: [], priorityMicroLamports: 50_000n });
  t.b.allOk(await t.b.run(t.owner, p.steps, "priority"));
  process.stderr.write(JSON.stringify(t.b.sizes) + "\n");
  for (const s of Object.values(t.b.sizes)) expect(s).toBeLessThanOrEqual(1232);
});
