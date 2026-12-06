/** Core check page (local network only): no styling, driven by Playwright. */
import { useEffect, useState } from "react";
import { interruptedAction, clearPending, client, validators, connect, execute, lock, newMnemonic, plan, registerDevWallet, startWalletDiscovery, unlock, useVaults, useWallet, formatSol } from "@/core";

export default function CoreCheck() {
  const w = useWallet();
  const { vaults, refresh } = useVaults(w.owner);
  const [log, setLog] = useState<string[]>([]);
  const say = (s: string) => setLog((l) => [...l, s]);
  useEffect(() => {
    registerDevWallet();
    startWalletDiscovery();
  }, []);
  const step = async (name: string, f: () => Promise<unknown>) => {
    try {
      const t = performance.now();
      await f();
      say(`OK ${name} (${Math.round(performance.now() - t)} ms)`);
    } catch (e) {
      const logs = (e as { context?: { logs?: string[] } })?.context?.logs;
      say(`FAIL ${name}: ${e instanceof Error ? e.message : e}${logs ? "\n" + logs.join("\n") : ""}`);
      throw e;
    }
  };
  const all = async () => {
    const dev = w.wallets.find((x) => x.name === "Local test wallet");
    if (!dev) return say("FAIL no dev wallet");
    await step("connect", () => connect(dev));
  };
  const flow = async () => {
    const owner = (window as unknown as { __owner: string }).__owner as never;
    const m = newMnemonic();
    await step("unlock", async () => void (unlock(m) || Promise.reject(new Error("bad phrase"))));
    let vault = "" as never;
    await step("create", async () => {
      const p = await plan.create(owner);
      vault = p.vault as never;
      await execute(owner, p.steps, () => {});
    });
    await step("deposit 5", async () => execute(owner, await plan.deposit(owner, vault, 5_000_000_000n), () => {}));
    await step("withdraw 1", async () => execute(owner, await plan.action(vault, { kind: "withdraw", amount: 1_000_000_000n, destination: owner }), () => {}));
    await step("rotate", async () => execute(owner, await plan.rotate(vault), () => {}));
    await step("withdraw after rotation", async () => execute(owner, await plan.action(vault, { kind: "withdraw", amount: 1_000_000_000n, destination: owner }), () => {}));
    await step("interrupted withdrawal is resent identically", async () => {
      const input = { kind: "withdraw" as const, amount: 300_000_000n, destination: owner };
      const first = await plan.action(vault, input);
      await execute(owner, first.slice(0, 1), () => {}); // only the "write" tx goes through
      await refresh();
      const v = (await client.vaultsOf(owner)).find((x) => x.address === vault)!;
      const pending = await interruptedAction({ vault: v } as never);
      if (!pending) throw new Error("interruption not detected");
      const again = await plan.action(vault, input);
      const a = first[0]!.instructions.at(-1)!.data!, b = again[0]!.instructions.at(-1)!.data!;
      if (a.length !== b.length || !a.every((x, i) => x === b[i])) throw new Error("signature changed on resend");
      await execute(owner, again, () => {});
      clearPending(vault);
    });
    await step("stake 2 with the local validator", async () => {
      const [v] = await validators();
      if (!v) throw new Error("no validator");
      await execute(owner, await plan.action(vault, { kind: "stake", amount: 2_000_000_000n, vote: v.vote }), () => {});
    });
    await step("deactivate", async () => execute(owner, await plan.action(vault, { kind: "deactivate", index: 0 }), () => {}));
    await refresh();
    lock();
    say("DONE");
  };
  useEffect(() => {
    (window as unknown as { __owner: string | null }).__owner = w.owner;
  }, [w.owner]);
  return (
    <main>
      <p id="wallets">{w.wallets.map((x) => x.name).join(",")}</p>
      <p id="owner">{w.owner}</p>
      <button id="connect" onClick={all}>connect</button>
      <button id="flow" onClick={flow}>flow</button>
      <ul id="vaults">{vaults?.map((v) => <li key={v.vault.address}>{v.vault.address} {formatSol(v.vault.lamports)} key#{v.vault.keyIndex} leaf {v.vault.nextLeaf} verified={String(v.verified)} stakes={v.stakes.map((x) => `${x.index}:${x.phase}:${formatSol(x.lamports)}`).join(",")}</li>)}</ul>
      <pre id="log">{log.join("\n")}</pre>
    </main>
  );
}
