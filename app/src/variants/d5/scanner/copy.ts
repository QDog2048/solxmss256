/**
 * Scan result sentences, written by the page from the engine's `kind`, grade and `facts`.
 * Copy rules: address the reader as "you", no em dash, no exclamation mark, no banned words,
 * no promise about Bitcoin or EVM, no roadmap dates.
 * Only the engine's types are imported: none of its code enters the browser JS.
 */
import type { Grade, ScanResult } from "../../../../scan/src/types.ts";

export type { Grade, ScanResult };

/** Short grade label (mono tag next to the letter). */
export function gradeLabel(r: ScanResult): string {
  if (r.kind === "sol-safevaultq") return r.exposure === "protected" ? "Protected by SafeVaultQ" : "Vault closed";
  switch (r.grade) {
    case "A":
      return "Key hidden";
    case "B":
      return "Key exposed, empty";
    case "F":
      return "Key exposed, funds at stake";
    case "—":
      return "No private key";
    case "?":
      return "Depends on who controls it";
  }
}

/** Grade tone: acid for A (the only bright color: hidden or protected key), red for F, white otherwise. */
export function gradeTone(g: Grade): "acid" | "danger" | "plain" {
  return g === "A" ? "acid" : g === "F" ? "danger" : "plain";
}

export const FAMILY = { bitcoin: "Bitcoin", evm: "EVM", solana: "Solana" } as const;

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdFmtCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function usd(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return n < 100 ? usdFmtCents.format(n) : usdFmt.format(n);
}
const amountFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const amountBig = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export function amount(n: number): string {
  if (n === 0) return "0";
  if (n < 0.0001) return "<0.0001";
  return n >= 10_000 ? amountBig.format(n) : amountFmt.format(n);
}
const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-6)}` : a);

/** Result title (h2 of the result block). */
export function headline(r: ScanResult): string {
  const at = r.totalUsd !== null && r.totalUsd > 0 ? usd(r.totalUsd) : null;
  if (r.kind === "sol-safevaultq") return r.exposure === "protected" ? "Protected by SafeVaultQ" : "This SafeVaultQ vault is closed";
  switch (r.grade) {
    case "F":
      return at ? `${at} sits behind a public key` : "Funds sit behind a public key";
    case "B":
      return "The key is public, the wallet is empty";
    case "A":
      return "The key is still hidden";
    case "—":
      return r.kind === "burn" ? "Nobody holds a key for this address" : "This address has no private key";
    case "?":
      return "Safety depends on who controls it";
  }
}

/** One sentence below the title: what the grade means for this address. */
export function summary(r: ScanResult): string {
  if (r.kind === "sol-safevaultq")
    return r.exposure === "protected"
      ? "Every withdrawal from this vault needs the owner’s wallet and a hash-based signature from a separate 24-word phrase."
      : "A closed vault holds nothing and signs nothing anymore.";
  switch (r.grade) {
    case "F":
      return "Its public key is already on-chain. A large enough quantum computer could derive the private key from it and move these funds without you.";
    case "B":
      return "Its public key is on-chain, but nothing of value sits on it right now.";
    case "A":
      return "Only a hash of the key is public. A quantum computer has nothing to work from until the key itself appears on-chain.";
    case "—":
      return "There is no private key to attack here.";
    case "?":
      return "No private key exists for this address itself. The keys that control it carry the risk.";
  }
}

/** Why: facts read on-chain, one sentence each. */
export function reasons(r: ScanResult): string[] {
  const f = r.facts;
  const out: string[] = [];
  const script = f.btcType === "P2SH" || f.btcType === "P2WSH";
  switch (r.kind) {
    case "btc-p2pk":
      out.push("Coins were paid straight to this address’s public key (P2PK), as in Bitcoin’s earliest blocks. That key has been public ever since.");
      break;
    case "btc-taproot":
      out.push("A Taproot address (bc1p…) contains its public key. The key has been public since the address was created, spent or not.");
      break;
    case "btc-spent":
      out.push(
        script
          ? `This address has spent ${plural(f.spends ?? 0, "time")}. Spending publishes the script and the public keys inside it.`
          : `This address has spent ${plural(f.spends ?? 0, "time")}. Each spend publishes the public key in the transaction.`,
      );
      if (f.pendingSpend) out.push("A spend from it is waiting in the mempool: the key is already broadcast.");
      if (r.holdings.length) out.push("Coins are still on it, so they sit behind a key that is now public.");
      break;
    case "btc-hash":
      out.push(
        script
          ? "This address only shows a hash of its script. The keys behind it have never appeared on-chain."
          : "This address only shows a hash of its public key. The key itself has never appeared on-chain.",
      );
      if (!f.txCount) out.push("It has no transactions yet.");
      break;
    case "evm-signed": {
      const on = (f.signedOn ?? []).map((s) => `${s.chain} (${plural(s.nonce, "transaction")})`);
      out.push(`It has sent transactions on ${list(on)}. Anyone can recover the public key from one of those signatures.`);
      out.push("The same key controls this address on every EVM chain, so one transaction exposes it on all of them.");
      if (f.delegated) out.push("It delegates to a contract (EIP-7702), but its original key keeps full control.");
      break;
    }
    case "evm-fresh":
      out.push("It has never sent a transaction on the chains checked. Only the address, a hash of the key, is public.");
      if (f.delegated) out.push("It delegates to a contract (EIP-7702), but its original key keeps full control.");
      break;
    case "evm-safe":
      out.push(
        f.safe
          ? `This is a Safe (${f.safe.threshold} of ${f.safe.owners} owners) that has executed transactions. Each one carries owner signatures, which reveal the owners’ public keys.`
          : "This is a Safe that has executed transactions. Each one carries owner signatures, which reveal the owners’ public keys.",
      );
      break;
    case "evm-contract":
      out.push(`This is a contract${f.contractOn?.length ? ` on ${list(f.contractOn)}` : ""}. No private key exists for the address itself.`);
      out.push("Whoever holds its owner, admin or upgrade keys decides what happens to the funds.");
      break;
    case "sol-wallet":
      out.push("On Solana, a wallet address is its Ed25519 public key. Every wallet is exposed from the moment it exists, used or not.");
      break;
    case "sol-program-owned":
      out.push(
        `This account is owned by a program${f.programOwner ? ` (${short(f.programOwner)})` : ""}${f.executable ? " and is a program itself" : ""}. That program, and the keys that control it, decide who can move its funds.`,
      );
      break;
    case "sol-pda":
      out.push("This address is off the Ed25519 curve: it is a program derived address. No private key exists for it.");
      break;
    case "sol-safevaultq": {
      const v = f.vault;
      if (v && v.open) {
        out.push("This is a SafeVaultQ vault. Withdrawals need two signatures: the owner’s wallet (Ed25519) and a hash-based signature (XMSS).");
        if (v.stakes > 0) out.push(`${plural(v.stakes, "stake account")} ${v.stakes === 1 ? "holds" : "hold"} ${amount(v.stakedSol)} SOL staked from it.`);
        out.push("The owner’s wallet is still a regular Solana key, exposed like any other. On its own, it cannot move the vault’s SOL.");
      } else {
        out.push("This account is a SafeVaultQ vault that its owner has closed.");
      }
      break;
    }
    case "burn":
      out.push("This is a well-known burn address. Nobody holds its key, so anything sent here is gone for good.");
      break;
  }
  if (f.tokensFailed) out.push("Solana token balances did not load: only SOL is counted.");
  return out;
}

/** What to do: advice only for Bitcoin and EVM (no promise about other chains). */
export function advice(r: ScanResult): string[] {
  const g = r.grade;
  switch (r.family) {
    case "bitcoin":
      if (g === "F")
        return [
          "Move the coins to a new address that has never spent, and use it only to receive.",
          "Let your wallet send change to a fresh address on every spend. Most wallets do this already.",
          ...(r.kind === "btc-taproot" ? ["For long-term storage, prefer a native SegWit address (bc1q…) that has never spent."] : []),
        ];
      if (g === "B") return ["Do not send anything to this address again. Its key stays public for good."];
      return [
        "Keep it receive-only. When you spend, send the change to a new address.",
        "A spend reveals the key for the minutes before it confirms, so move everything in one transaction.",
      ];
    case "evm":
      if (r.kind === "burn") return ["Never send funds to this address."];
      if (r.kind === "evm-safe") return ["Move to fresh owner keys that have never signed anything, and keep them unused until you need them."];
      if (r.kind === "evm-contract") return ["Scan every key that can move funds or upgrade this contract."];
      if (g === "F")
        return [
          "Keep long-term holdings on a fresh address that has never signed anything, and only receive on it.",
          "Wallet logins, permits and signed messages also reveal the key. Avoid them on that address.",
        ];
      if (g === "B") return ["Fine for daily use. Do not keep savings on this address: its key stays public."];
      return ["Keep it receive-only. The first transaction or message you sign reveals the key."];
    case "solana":
      if (r.kind === "sol-wallet")
        return g === "F"
          ? ["Move the SOL you hold for the long term into a vault that needs a post-quantum signature to leave."]
          : ["Nothing to move right now. Keep savings in a vault that needs a post-quantum signature to leave."];
      if (r.kind === "sol-safevaultq")
        return r.exposure === "protected" ? ["Nothing to change for the vault. Scan the owner wallet to see what it holds outside the vault."] : ["Nothing to protect here."];
      if (r.kind === "sol-program-owned") return ["Check the program and the keys that can upgrade it."];
      if (r.kind === "burn") return ["Never send funds to this address."];
      return ["Nothing to protect here."];
  }
}

/** Neutral line for Bitcoin and EVM: what SafeVaultQ does today, with no promise. */
export const SCOPE_LINE = "SafeVaultQ protects SOL today. It does not cover Bitcoin or EVM assets.";

/** "Protect" button: only for an exposed Solana wallet. */
export const canProtect = (r: ScanResult) => r.kind === "sol-wallet" && r.exposure === "exposed";
