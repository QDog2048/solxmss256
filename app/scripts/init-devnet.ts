// Initializes the program config on devnet (admin and treasury = devnet test key), then writes .env.devnet.
// Usage: mise exec -- node scripts/init-devnet.ts
import { readFileSync, writeFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { cluster, ix, programDataPda, programPdas, VaultClient, rpcSource } from "../../sdk/src/index.ts";

const rpc = createSolanaRpc("https://api.devnet.solana.com");
const rpcSubscriptions = createSolanaRpcSubscriptions("wss://api.devnet.solana.com");
const load = (f: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const authority = await load("../devnet/authority.json");
const programId = (await load("../devnet/program-id.json")).address;
const c = cluster("devnet", programId);
const client = new VaultClient(rpcSource(rpc), c);

let ready = false;
try {
  await client.config();
  ready = true;
} catch {}
if (!ready) {
  const p = await programPdas(programId);
  const [pd] = await programDataPda(programId);
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(authority, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) =>
      appendTransactionMessageInstructions(
        [ix.initConfig(p, { payer: authority.address, authority: authority.address, programData: pd, admin: authority.address, treasuryDestination: authority.address, createFee: 100_000_000n, commissionBps: 1_000, withdrawFeeBps: 20, depositCap: 100_000_000_000n })],
        m,
      ),
  );
  const tx = await signTransactionMessageWithSigners(msg);
  await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(tx as never, { commitment: "confirmed" });
  console.log("init_config:", getSignatureFromTransaction(tx));
}
console.log("config:", await client.config());
writeFileSync(".env.devnet", `PUBLIC_QV_CLUSTER=devnet\nPUBLIC_QV_PROGRAM_ID=${programId}\n# Worker relay to a dedicated devnet RPC; same origin, no key in the site.\nPUBLIC_QV_RPC=https://safevaultq.com/api/rpc\nPUBLIC_QV_WS=\n`);
console.log("wrote .env.devnet for program", programId, address(programId));
