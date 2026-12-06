// Sets the per-vault deposit cap. Admin = test key on devnet; on mainnet it will be the multisig.
// Usage: mise exec -- node scripts/set-deposit-cap.ts devnet 100      (in SOL; "unlimited" for no cap)
import { readFileSync } from "node:fs";
import {
  appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createSolanaRpc, createSolanaRpcSubscriptions,
  createTransactionMessage, getSignatureFromTransaction, pipe, sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import { cluster, ix, programPdas, rpcSource, VaultClient, UNLIMITED_DEPOSIT_CAP } from "../../sdk/src/index.ts";

const [net, amount] = process.argv.slice(2);
if (net !== "devnet" && net !== "localnet") throw new Error("usage: set-deposit-cap.ts devnet|localnet <SOL|unlimited>");
const urls = net === "devnet" ? ["https://api.devnet.solana.com", "wss://api.devnet.solana.com"] : ["http://127.0.0.1:8899", "ws://127.0.0.1:8900"];
const dir = net === "devnet" ? "../devnet" : "localnet";
const cap = amount === "unlimited" ? UNLIMITED_DEPOSIT_CAP : BigInt(Math.round(Number(amount) * 1e9));
if (amount !== "unlimited" && !(Number(amount) >= 0)) throw new Error("bad amount");
const rpc = createSolanaRpc(urls[0]!);
const load = async (f: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const admin = await load(`${dir}/authority.json`);
const programId = (await load(`${dir}/program-id.json`)).address;
const client = new VaultClient(rpcSource(rpc), cluster(net, programId));
console.log("before:", (await client.config()).depositCap);
const pdas = await programPdas(programId);
const { value: bh } = await rpc.getLatestBlockhash().send();
const msg = pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayerSigner(admin, m), (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m), (m) => appendTransactionMessageInstructions([ix.setDepositCap(pdas, admin.address, cap)], m));
const tx = await signTransactionMessageWithSigners(msg);
await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions: createSolanaRpcSubscriptions(urls[1]!) })(tx as never, { commitment: "confirmed" });
console.log("tx:", getSignatureFromTransaction(tx));
console.log("after:", (await client.config()).depositCap);
