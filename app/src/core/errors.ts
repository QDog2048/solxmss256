/** Readable error messages: the problem, then what to do. */
const PROGRAM: Record<number, string> = {
  9: "This wallet does not control this vault. Connect the wallet that controls it.",
  10: "The vault changed since you prepared this action. Prepare it again.",
  11: "This action expired before it reached the network. Prepare it again.",
  12: "Fees went up after you reviewed them. Review the new fees and try again.",
  14: "The post-quantum signature was rejected. Check that you entered the right 24 words.",
  15: "This signature slot was already used. Prepare the action again.",
  16: "This key has no ordinary signatures left. Rotate the key to keep using the vault.",
  17: "The vault must keep a small rent reserve. Lower the amount.",
  18: "Enter an amount above zero.",
  20: "This vault is closed. You can still withdraw what remains.",
  22: "Unstake everything before closing the vault.",
  29: "This stake slot is in use. Try again.",
  30: "There is no stake in this slot.",
  31: "This deposit would take the vault above its beta limit. Lower the amount.",
  32: "This vault has no rescue phrase.",
  33: "A rescue request is pending on this vault. It must be cancelled or finished first.",
  34: "No rescue request is pending on this vault.",
  35: "The 7-day delay has not passed yet. Come back when the countdown ends.",
};
import { CLUSTER } from "./config.ts";

export function explainError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Transaction sent but confirmation unknown: never say "nothing moved".
  if (e instanceof Error && e.name === "UnconfirmedError")
    return "The network has not confirmed this transaction yet. It may still go through: refresh your vault and check it before you try again.";
  // Only codes emitted by OUR program are translated: the stake program has its own
  // codes (e.g. 0x10 at the start of an epoch), which mean something else.
  const ours = msg.match(new RegExp(`Program ${CLUSTER.programId} failed: custom program error: 0x([0-9a-f]+)`, "i"));
  if (ours && PROGRAM[parseInt(ours[1]!, 16)]) return PROGRAM[parseInt(ours[1]!, 16)]!;
  if (/Program Stake1{38} failed/.test(msg)) return "The Solana stake program refused this step. Wait a few seconds and try again.";
  if (/Custom\(\d+\)|custom program error/i.test(msg)) return "The transaction failed on-chain. Nothing moved. Prepare the action again.";
  if (/-32005|numSlotsBehind|behind by|Node is unhealthy/i.test(msg)) return "The Solana node is catching up. Wait a few seconds and try again.";
  if (/\b429\b|Too Many Requests/i.test(msg)) return "The Solana node is busy. Wait a few seconds, refresh your vault, then try again.";
  if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(msg)) return "The Solana network cannot be reached. Check your connection and try again.";
  if (/rejected|denied|declined|cancel/i.test(msg)) return "You declined the request in your wallet. Nothing was sent.";
  if (/insufficient (funds|lamports)/i.test(msg)) return "Your wallet does not hold enough SOL for this action and its network fees.";
  if (/blockhash/i.test(msg)) return "The network took too long to answer. Try again: your signature will be reused.";
  return msg;
}
