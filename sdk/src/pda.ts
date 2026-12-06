import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { BPF_LOADER_UPGRADEABLE, SEEDS } from "./constants.ts";
import { u32le, u64le } from "./bytes.ts";

const enc = getAddressEncoder();
const s = (x: string) => new TextEncoder().encode(x);
export const addrBytes = (a: Address) => new Uint8Array(enc.encode(a));

export async function configPda(programId: Address) {
  return getProgramDerivedAddress({ programAddress: programId, seeds: [s(SEEDS.config)] });
}
export async function treasuryPda(programId: Address) {
  return getProgramDerivedAddress({ programAddress: programId, seeds: [s(SEEDS.treasury)] });
}
export async function vaultPda(programId: Address, owner: Address, vaultId: bigint) {
  return getProgramDerivedAddress({ programAddress: programId, seeds: [s(SEEDS.vault), addrBytes(owner), u64le(vaultId)] });
}
/** Signature buffer: addressed by its content. */
export async function bufferPda(programId: Address, vault: Address, nonce: bigint, head: Uint8Array) {
  return getProgramDerivedAddress({
    programAddress: programId,
    seeds: [s(SEEDS.pqsig), addrBytes(vault), u64le(nonce), keccak_256(head)],
  });
}
/** Recovery buffer: addressed by its content AND its payer. */
export async function recBufferPda(programId: Address, vault: Address, nonce: bigint, head: Uint8Array, payer: Address) {
  return getProgramDerivedAddress({
    programAddress: programId,
    seeds: [s(SEEDS.pqrec), addrBytes(vault), u64le(nonce), keccak_256(head), addrBytes(payer)],
  });
}
/** Stake account of generation `generation`. */
export async function stakePda(programId: Address, vault: Address, generation: number) {
  return getProgramDerivedAddress({ programAddress: programId, seeds: [s(SEEDS.stake), addrBytes(vault), u32le(generation)] });
}
export async function programDataPda(programId: Address) {
  return getProgramDerivedAddress({ programAddress: BPF_LOADER_UPGRADEABLE, seeds: [addrBytes(programId)] });
}
