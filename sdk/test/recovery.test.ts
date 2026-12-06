/**
 * End-to-end recovery through the SDK: rescue phrase added
 * in settings, request by a new wallet, 7-day delay on the
 * cluster clock, permissionless finish, cancellation by the 24 words alone.
 */
import { describe, expect, test } from "vitest";
import { Clock } from "litesvm";
import { Bench, SOL, LOCAL } from "./harness.ts";
import {
  LeafGuard,
  MemoryLeafStore,
  PqKey,
  RECOVERY_DELAY_SECS,
  newMnemonic,
  prepareAction,
  prepareCancelRecovery,
  prepareCreateVault,
  prepareDeposit,
  prepareFinishRecovery,
  prepareRotate,
  prepareSetRecovery,
  prepareStartRecovery,
  programPdas,
  seedFromMnemonic,
  vaultKeyMatches,
  trustedLeaves,
  ix,
} from "../src/index.ts";

const seed = seedFromMnemonic(newMnemonic());

async function setup() {
  const b = await Bench.create();
  const owner = await b.funded(50n * SOL);
  const guard = new LeafGuard(new MemoryLeafStore());
  const c = await prepareCreateVault({ cluster: LOCAL, owner: owner.address, vaultId: 0n, seed, guard, currentSlot: await b.client.slot(), config: await b.client.config(), bufferLeaves: [] });
  b.allOk(await b.run(owner, c.steps, "create"));
  b.ok(await b.send(owner, (await prepareDeposit(LOCAL, owner.address, c.vault, 10n * SOL)).instructions));
  const vault = async () => (await b.client.vault(c.vault))!;
  const leaves = async () => trustedLeaves(await b.client.buffers(c.vault), owner.address);
  const common = async () => ({ cluster: LOCAL, guard, currentSlot: await b.client.slot(), bufferLeaves: await leaves() });
  const rescueSeed = seedFromMnemonic(newMnemonic());
  const s = await prepareSetRecovery({ ...(await common()), vault: await vault(), key: c.key, rescueSeed });
  b.allOk(await b.run(owner, s.steps, "set rescue"));
  return { b, owner, guard, key: c.key, vaultAddr: c.vault, vault, common, rescueSeed };
}
function setTime(b: Bench, unix: bigint) {
  const c = b.svm.getClock();
  b.svm.setClock(new Clock(c.slot, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, unix));
  b.svm.expireBlockhash();
}

describe("rescue phrase through the SDK", () => {
  test("set, request, wait 7 days on the cluster clock, finish, use", async () => {
    const t = await setup();
    let v = await t.vault();
    expect(v.recovery?.keyIndex).toBe(1);
    expect(v.authority).toBe(t.owner.address);

    const heir = await t.b.funded(5n * SOL);
    const newSeed = seedFromMnemonic(newMnemonic());
    const start = await prepareStartRecovery({ ...(await t.common()), vault: v, rescueSeed: t.rescueSeed, newSeed, newAuthority: heir.address });
    t.b.allOk(await t.b.run(heir, start.steps, "start rescue"));
    v = await t.vault();
    const now = await t.b.client.unixTime();
    expect(v.pending?.authority).toBe(heir.address);
    expect(v.pending?.unlockAt).toBe(now + RECOVERY_DELAY_SECS);
    expect(await t.b.client.buffers(t.vaultAddr)).toHaveLength(0); // pqrec buffers returned to the payer

    // Too early: refused by both the SDK and the program.
    await expect(prepareFinishRecovery(LOCAL, v, now)).rejects.toThrow(/7-day/);
    const early = await t.b.send(heir, [ix.finishRecovery(await programPdas(LOCAL.programId), t.vaultAddr)]);
    expect(Bench.customError(early)).toBe(35);

    // During the delay, the owner can still act.
    const w = await prepareAction({ ...(await t.common()), vault: v, key: t.key, action: { kind: "withdraw", amount: SOL, destination: t.owner.address }, config: await t.b.client.config() });
    t.b.allOk(await t.b.run(t.owner, w.steps, "withdraw during delay"));

    setTime(t.b, v.pending!.unlockAt);
    const anyone = await t.b.funded(SOL);
    const fin = await prepareFinishRecovery(LOCAL, await t.vault(), await t.b.client.unixTime());
    t.b.ok(await t.b.send(anyone, fin.instructions, "finish rescue"));

    v = await t.vault();
    expect(v.authority).toBe(heir.address);
    expect(v.owner).toBe(t.owner.address);
    expect(v.pending).toBeNull();
    expect(v.keyIndex).toBe(1);
    expect(await t.b.client.vaultsOf(t.owner.address)).toHaveLength(0);
    expect((await t.b.client.vaultsOf(heir.address)).map((x) => x.address)).toEqual([t.vaultAddr]);
    const newKey = PqKey.derive(newSeed, LOCAL, t.vaultAddr, v.keyIndex);
    expect(vaultKeyMatches(v, newKey.publicKey)).toBe(true); // the new 24 words open the vault
    expect(vaultKeyMatches(v, PqKey.derive(seed, LOCAL, t.vaultAddr, v.keyIndex).publicKey)).toBe(false);

    const dest = (await t.b.funded(0n)).address;
    const w2 = await prepareAction({ ...(await t.common()), vault: v, key: newKey, action: { kind: "withdraw", amount: 2n * SOL, destination: dest }, config: await t.b.client.config() });
    t.b.allOk(await t.b.run(heir, w2.steps, "withdraw after rescue"));
    // The old wallet can no longer do anything.
    await expect(prepareAction({ ...(await t.common()), vault: await t.vault(), key: t.key, action: { kind: "withdraw", amount: SOL, destination: dest }, config: await t.b.client.config() })).rejects.toThrow(/does not control/);

    for (const [k, n] of Object.entries(t.b.sizes)) expect(n, k).toBeLessThanOrEqual(1232);
  });

  test("24 words alone cancel from any wallet; the leaf minimum only binds the requested key", async () => {
    const t = await setup();
    const heir = await t.b.funded(5n * SOL);
    const start = await prepareStartRecovery({ ...(await t.common()), vault: await t.vault(), rescueSeed: t.rescueSeed, newSeed: seedFromMnemonic(newMnemonic()), newAuthority: heir.address });
    t.b.allOk(await t.b.run(heir, start.steps));
    // Rotation and new phrase refused while the request is pending.
    await expect(prepareRotate({ ...(await t.common()), vault: await t.vault(), oldKey: t.key, seed })).rejects.toThrow(/pending/);

    const stranger = await t.b.funded(SOL);
    const c = await prepareCancelRecovery({ ...(await t.common()), vault: await t.vault(), key: t.key, payer: stranger.address });
    t.b.allOk(await t.b.run(stranger, c.steps, "cancel rescue"));
    const v = await t.vault();
    expect(v.pending).toBeNull();
    expect(v.nextKeyMin.leaf).toBe(17); // proof at leaf 16: safety skip without local state
    expect(v.recovery).toBeNull(); // cancelling removes the rescue phrase

    const r = await prepareRotate({ ...(await t.common()), vault: v, oldKey: t.key, seed });
    t.b.allOk(await t.b.run(t.owner, r.steps, "rotate after cancel"));
    const after = await t.vault();
    expect(after.keyIndex).toBe(1);
    expect(after.nextLeaf).toBe(17); // a different key than the requested one: no minimum, skip of 16 only
    expect(after.nextKeyMin.leaf).toBe(0);
  });

  test("wrong rescue phrase is refused before signing; removal works", async () => {
    const t = await setup();
    const heir = await t.b.funded(SOL);
    await expect(
      prepareStartRecovery({ ...(await t.common()), vault: await t.vault(), rescueSeed: seedFromMnemonic(newMnemonic()), newSeed: seedFromMnemonic(newMnemonic()), newAuthority: heir.address }),
    ).rejects.toThrow(/does not match/);
    // The main phrase is not a rescue phrase (separate domains).
    await expect(prepareStartRecovery({ ...(await t.common()), vault: await t.vault(), rescueSeed: seed, newSeed: seedFromMnemonic(newMnemonic()), newAuthority: heir.address })).rejects.toThrow(
      /does not match/,
    );
    const rm = await prepareSetRecovery({ ...(await t.common()), vault: await t.vault(), key: t.key, rescueSeed: null });
    t.b.allOk(await t.b.run(t.owner, rm.steps, "remove rescue"));
    expect((await t.vault()).recovery).toBeNull();
    expect((await t.vault()).recoveryKeyIndex).toBe(1);
  });
});
