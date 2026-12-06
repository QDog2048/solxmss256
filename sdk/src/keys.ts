/**
 * Post-quantum seed (24 words separate from the wallet, no passphrase)
 * and XMSS key derivation, deterministic-salt signing.
 *
 * The seed never leaves the browser: no function in this module
 * makes a network call.
 */
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { SecretKey } from "@blueshift-gg/solana-xmss/hazmat";
import type { Address } from "@solana/kit";
import { LEAVES, PQ_PUBLIC_KEY_LEN, type Cluster } from "./constants.ts";
import { concat, u32be } from "./bytes.ts";
import { addrBytes } from "./pda.ts";

const LEAF_SECRET_LEN = 828; // 36 chains x 23 bytes
const PARAMETER_LEN = 18;
const enc = new TextEncoder();
/**
 * Two uses, two domains: a recovery phrase can never
 * yield a main key, even through an input mistake.
 */
export type KeyPurpose = "main" | "recovery";
const DOMAINS: Record<KeyPurpose, { keygen: Uint8Array; salt: Uint8Array }> = {
  main: { keygen: enc.encode("QVAULT/xmss-keygen/v2"), salt: enc.encode("QVAULT/xmss-salt/v2") },
  recovery: { keygen: enc.encode("QVAULT/xmss-recovery/v1"), salt: enc.encode("QVAULT/xmss-recovery-salt/v1") },
};

export const MNEMONIC_WORDS = 24;
export const WORDLIST: readonly string[] = wordlist;

/** 24 words = 256 bits drawn from the platform CSPRNG (crypto.getRandomValues). */
export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256);
}
export function normalizeMnemonic(m: string): string {
  return m.normalize("NFKD").trim().toLowerCase().split(/\s+/).join(" ");
}
export function isValidMnemonic(m: string): boolean {
  const n = normalizeMnemonic(m);
  return n.split(" ").length === MNEMONIC_WORDS && validateMnemonic(n, wordlist);
}
/** 64-byte BIP39 seed, no passphrase. */
export function seedFromMnemonic(m: string): Uint8Array {
  const n = normalizeMnemonic(m);
  if (!isValidMnemonic(n)) throw new Error("Invalid recovery phrase: 24 English words with a valid checksum are required");
  return mnemonicToSeedSync(n);
}

/** Key number `keyIndex` of vault `vault` on network `c`. About 350 ms. */
export class PqKey {
  readonly publicKey: Uint8Array;
  private readonly secret: SecretKey;
  private readonly seed: Uint8Array;
  readonly cluster: Cluster;
  readonly vault: Address;
  readonly keyIndex: number;
  readonly purpose: KeyPurpose;
  private constructor(secret: SecretKey, seed: Uint8Array, cluster: Cluster, vault: Address, keyIndex: number, purpose: KeyPurpose) {
    this.secret = secret;
    this.seed = seed;
    this.cluster = cluster;
    this.vault = vault;
    this.keyIndex = keyIndex;
    this.purpose = purpose;
    this.publicKey = secret.verifyingKey().toBytes();
    if (this.publicKey.length !== PQ_PUBLIC_KEY_LEN) throw new Error("unexpected XMSS public key size");
  }
  /** `purpose` "recovery": recovery key number `keyIndex` (= the vault's REC_KEY_INDEX). */
  static derive(seed: Uint8Array, c: Cluster, vault: Address, keyIndex: number, purpose: KeyPurpose = "main"): PqKey {
    if (seed.length !== 64) throw new Error("seed must be 64 bytes");
    if (!Number.isInteger(keyIndex) || keyIndex < 0) throw new Error("invalid key index");
    const total = LEAVES * LEAF_SECRET_LEN + PARAMETER_LEN;
    const input = concat(DOMAINS[purpose].keygen, c.genesisHash, addrBytes(vault), u32be(keyIndex), seed);
    const stream = shake256(input, { dkLen: total });
    const sk = SecretKey.fromSecrets(stream.subarray(0, LEAVES * LEAF_SECRET_LEN), stream.subarray(LEAVES * LEAF_SECRET_LEN));
    stream.fill(0); // best effort: JS does not guarantee erasure
    input.fill(0);
    return new PqKey(sk, seed.slice(), c, vault, keyIndex, purpose);
  }
  /**
   * Deterministic-salt signature. DO NOT call directly: go through
   * LeafGuard, which guarantees a leaf never signs two different messages.
   * @internal
   */
  signRaw(leaf: number, digest: Uint8Array): Uint8Array {
    if (digest.length !== 32) throw new Error("digest must be 32 bytes");
    const prefix = concat(DOMAINS[this.purpose].salt, this.cluster.genesisHash, addrBytes(this.vault), u32be(this.keyIndex), u32be(leaf), digest, this.seed);
    let counter = 0;
    const sig = this.secret.signAt(leaf, digest, (buf: Uint8Array) => {
      buf.set(shake256(concat(prefix, u32be(counter++)), { dkLen: buf.length }));
    });
    prefix.fill(0);
    return sig.toBytes();
  }
}
