// Initializes the program config on the local validator, then writes .env.
// Usage: mise exec -- node scripts/init-localnet.ts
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

const rpc = createSolanaRpc("http://127.0.0.1:8899");
const rpcSubscriptions = createSolanaRpcSubscriptions("ws://127.0.0.1:8900");
const load = (f: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const authority = await load("localnet/authority.json");
const programId = (await load("localnet/program-id.json")).address;
const c = cluster("localnet", programId);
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
writeFileSync(".env", `PUBLIC_QV_CLUSTER=localnet\nPUBLIC_QV_PROGRAM_ID=${programId}\nPUBLIC_QV_RPC=http://127.0.0.1:8899\nPUBLIC_QV_WS=ws://127.0.0.1:8900\n`);
console.log("wrote .env for program", programId, address(programId));
