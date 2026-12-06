/**
 * TEST wallet, local network only (never in a devnet or mainnet
 * build): it lets you walk through the app and take screenshots
 * without an extension. Key in sessionStorage, funded by local airdrop.
 */
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  createKeyPairFromPrivateKeyBytes,
  getAddressFromPublicKey,
  getTransactionDecoder,
  getTransactionEncoder,
  lamports,
  partiallySignTransaction,
} from "@solana/kit";
import { CHAIN, DEV_WALLET_ENABLED, rpc } from "./config.ts";

const KEY = "qv:dev-wallet-key";
const ICON =
  "data:image/svg+xml;base64," +
  btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#111"/><path d="M9 22V10h6a4 4 0 010 8H9" stroke="#fff" stroke-width="2.5" fill="none"/></svg>');

export function registerDevWallet() {
  if (!DEV_WALLET_ENABLED || typeof window === "undefined") return;
  let bytes = sessionStorage.getItem(KEY);
  if (!bytes) {
    bytes = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    sessionStorage.setItem(KEY, bytes);
  }
  const priv = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
  const ready = (async () => {
    const kp = await createKeyPairFromPrivateKeyBytes(priv);
    const addr = await getAddressFromPublicKey(kp.publicKey);
    const pk = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const account: WalletAccount = { address: addr, publicKey: pk, chains: [CHAIN], features: ["solana:signTransaction"] };
    return { kp, addr, account };
  })();
  let accounts: WalletAccount[] = [];
  const wallet: Wallet = {
    version: "1.0.0",
    name: "Local test wallet",
    icon: ICON as Wallet["icon"],
    chains: [CHAIN],
    get accounts() {
      return accounts;
    },
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: async () => {
          const { addr, account } = await ready;
          accounts = [account];
          const bal = await rpc.getBalance(addr).send();
          if (bal.value < 10_000_000_000n) await rpc.requestAirdrop(addr, lamports(50_000_000_000n)).send();
          return { accounts };
        },
      },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: [0],
        signTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
          const { kp } = await ready;
          return Promise.all(
            inputs.map(async (i) => {
              const tx = getTransactionDecoder().decode(i.transaction);
              const signed = await partiallySignTransaction([kp], tx as never);
              return { signedTransaction: new Uint8Array(getTransactionEncoder().encode(signed)) };
            }),
          );
        },
      },
    } as Wallet["features"],
  };
  getWallets().register(wallet);
}
