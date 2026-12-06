import bs58 from "bs58";
import bs58check from "bs58check";
import { bech32, bech32m } from "bech32";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { ScanFailure, type BitcoinType } from "./types.ts";

export type Detected =
  | { family: "bitcoin"; address: string; type: BitcoinType }
  | { family: "evm"; address: string }
  | { family: "solana"; address: string; bytes: Uint8Array };

const MAX_LEN = 100;
const UNKNOWN = "This is not a Bitcoin, Ethereum or Solana address. Check it and paste it again.";

/** Recognizes and validates the address (checksums included). Makes no network call. */
export function detectAddress(raw: string): Detected {
  const input = raw.trim();
  if (!input) throw new ScanFailure("Paste an address to scan.");
  if (input.length > MAX_LEN || /\s/.test(input)) throw new ScanFailure("Paste a single address, without spaces.");

  if (/^0x/i.test(input)) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(input)) throw new ScanFailure("An EVM address is 0x followed by 40 hex characters. Check it and paste it again.");
    const body = input.slice(2);
    const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
    if (mixed && toChecksum(body.toLowerCase()) !== body) throw new ScanFailure("This EVM address has a typo: its checksum does not match.");
    return { family: "evm", address: "0x" + body.toLowerCase() };
  }

  const lower = input.toLowerCase();
  if (lower.startsWith("bc1")) {
    if (input !== lower && input !== input.toUpperCase()) throw new ScanFailure("This Bitcoin address mixes upper and lower case. Check it and paste it again.");
    return { family: "bitcoin", address: lower, type: decodeSegwit(lower) };
  }
  if (/^(tb1|bcrt1)/.test(lower)) throw new ScanFailure("This is a Bitcoin testnet address. Paste a mainnet address.");

  let bytes: Uint8Array;
  try {
    bytes = bs58.decode(input);
  } catch {
    throw new ScanFailure(UNKNOWN);
  }
  if (bytes.length === 25) {
    let payload: Uint8Array;
    try {
      payload = bs58check.decode(input);
    } catch {
      throw new ScanFailure("This Bitcoin address has a typo: its checksum does not match.");
    }
    if (payload[0] === 0x00) return { family: "bitcoin", address: input, type: "P2PKH" };
    if (payload[0] === 0x05) return { family: "bitcoin", address: input, type: "P2SH" };
    throw new ScanFailure("This is not a Bitcoin mainnet address. Paste a mainnet address.");
  }
  if (bytes.length === 32) return { family: "solana", address: input, bytes };
  throw new ScanFailure(UNKNOWN);
}

function decodeSegwit(addr: string): BitcoinType {
  let version: number;
  let program: number[];
  try {
    const d = bech32.decode(addr, 90);
    version = d.words[0]!;
    if (version !== 0) throw new Error("v1+ must be bech32m");
    program = bech32.fromWords(d.words.slice(1));
  } catch {
    try {
      const d = bech32m.decode(addr, 90);
      version = d.words[0]!;
      if (version === 0) throw new Error("v0 must be bech32");
      program = bech32m.fromWords(d.words.slice(1));
    } catch {
      throw new ScanFailure("This Bitcoin address has a typo: its checksum does not match.");
    }
  }
  if (version === 0 && program.length === 20) return "P2WPKH";
  if (version === 0 && program.length === 32) return "P2WSH";
  if (version === 1 && program.length === 32) return "P2TR";
  throw new ScanFailure("The scanner does not support this Bitcoin address type yet.");
}

function toChecksum(lowerHex: string) {
  const hash = keccak_256(new TextEncoder().encode(lowerHex));
  let out = "";
  for (let i = 0; i < lowerHex.length; i++) {
    const nibble = (hash[i >> 1]! >> (i % 2 === 0 ? 4 : 0)) & 0xf;
    out += nibble >= 8 ? lowerHex[i]!.toUpperCase() : lowerHex[i];
  }
  return out;
}
