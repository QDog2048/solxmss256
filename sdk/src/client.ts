/**
 * Chain reading, with re-verification of everything that comes back.
 * The source is abstract: RPC in production, LiteSVM in the tests.
 */
import { address, getBase58Decoder, getBase58Encoder, type Address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { DISC, PQREC, PQSIG, STAKE_PROGRAM, VAULT, type Cluster } from "./constants.ts";
import { equalBytes } from "./bytes.ts";
import { addrBytes, configPda, stakePda, vaultPda } from "./pda.ts";
import { decodeBuffer, decodeConfig, decodeStakeAccount, decodeVault, type StakeInfo, type RawAccount, type Buffer, type Config, type Vault } from "./state.ts";

export interface Filter {
  dataSize: number;
  memcmp: { offset: number; bytes: Uint8Array }[];
}
export interface AccountSource {
  getAccount(address: Address): Promise<RawAccount | null>;
  getProgramAccounts(programId: Address, filter: Filter): Promise<RawAccount[]>;
  getSlot(): Promise<bigint>;
  getGenesisHash(): Promise<Uint8Array | null>;
  getEpoch(): Promise<bigint>;
}
const CLOCK_SYSVAR = address("SysvarC1ock11111111111111111111111111111111");

const b58 = getBase58Decoder();
export function rpcSource(rpc: Rpc<SolanaRpcApi>): AccountSource {
  const raw = (address: Address, v: { owner: Address; lamports: bigint; data: readonly [string, string] }): RawAccount => ({
    address,
    owner: v.owner,
    lamports: BigInt(v.lamports),
    data: Uint8Array.from(atob(v.data[0]), (ch) => ch.charCodeAt(0)),
  });
  return {
    async getAccount(address) {
      const { value } = await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
      return value ? raw(address, value as never) : null;
    },
    async getProgramAccounts(programId, f) {
      const res = await rpc
        .getProgramAccounts(programId, {
          encoding: "base64",
          commitment: "confirmed",
          filters: [{ dataSize: BigInt(f.dataSize) }, ...f.memcmp.map((m) => ({ memcmp: { offset: BigInt(m.offset), bytes: b58.decode(m.bytes) as never, encoding: "base58" as const } }))],
        })
        .send();
      return (res as unknown as { pubkey: Address; account: never }[]).map((r) => raw(r.pubkey, r.account));
    },
    async getSlot() {
      return BigInt(await rpc.getSlot({ commitment: "confirmed" }).send());
    },
    async getGenesisHash() {
      return new Uint8Array(getBase58Encoder().encode(await rpc.getGenesisHash().send()));
    },
    async getEpoch() {
      return BigInt((await rpc.getEpochInfo({ commitment: "confirmed" }).send()).epoch);
    },
  };
}

/** The RPC could lie about the filters: every returned account is re-verified. */
function matches(a: RawAccount, f: Filter) {
  return a.data.length === f.dataSize && f.memcmp.every((m) => equalBytes(a.data.subarray(m.offset, m.offset + m.bytes.length), m.bytes));
}

export class VaultClient {
  readonly source: AccountSource;
  readonly cluster: Cluster;
  constructor(source: AccountSource, cluster: Cluster) {
    this.source = source;
    this.cluster = cluster;
  }

  /** Refuses to work if the RPC is not on the expected network. */
  async checkCluster() {
    if (this.cluster.name === "localnet") return;
    const g = await this.source.getGenesisHash();
    if (!g || !equalBytes(g, this.cluster.genesisHash)) throw new Error(`The RPC endpoint is not on ${this.cluster.name}`);
  }
  slot() {
    return this.source.getSlot();
  }
  async config(): Promise<Config> {
    const [addr] = await configPda(this.cluster.programId);
    const a = await this.source.getAccount(addr);
    if (!a) throw new Error("The vault program is not initialized on this network");
    return decodeConfig(a, this.cluster.programId);
  }
  async vault(address: Address): Promise<Vault | null> {
    const a = await this.source.getAccount(address);
    return a ? decodeVault(a, this.cluster.programId) : null;
  }
  async balance(address: Address): Promise<bigint> {
    return (await this.source.getAccount(address))?.lamports ?? 0n;
  }
  /**
   * All vaults this wallet controls NOW (AUTHORITY field: after a
   * recovery, it is no longer the original wallet).
   * WARNING: only display those whose key comes from the user's seed.
   */
  async vaultsOf(authority: Address): Promise<Vault[]> {
    const f: Filter = { dataSize: VAULT.LEN, memcmp: [{ offset: 0, bytes: Uint8Array.of(DISC.VAULT) }, { offset: VAULT.AUTHORITY, bytes: addrBytes(authority) }] };
    const accts = (await this.source.getProgramAccounts(this.cluster.programId, f)).filter((a) => matches(a, f));
    const vaults = await Promise.all(accts.map((a) => decodeVault(a, this.cluster.programId)));
    return vaults.filter((v) => v.authority === authority).sort((x, y) => (x.vaultId < y.vaultId ? -1 : 1));
  }
  /** Vaults whose pending recovery request names this wallet (requester side). */
  async rescuesFor(authority: Address): Promise<Vault[]> {
    const f: Filter = {
      dataSize: VAULT.LEN,
      memcmp: [
        { offset: 0, bytes: Uint8Array.of(DISC.VAULT) },
        { offset: VAULT.PENDING, bytes: Uint8Array.of(1) },
        { offset: VAULT.PENDING_AUTHORITY, bytes: addrBytes(authority) },
      ],
    };
    const accts = (await this.source.getProgramAccounts(this.cluster.programId, f)).filter((a) => matches(a, f));
    const vaults = await Promise.all(accts.map((a) => decodeVault(a, this.cluster.programId)));
    return vaults.filter((v) => v.pending?.authority === authority);
  }
  /**
   * Next free id for a vault created by `owner`: read from the ORIGINAL
   * wallet (OWNER, in the address), not the current wallet. A vault recovered
   * by another wallet keeps its address and therefore its id.
   */
  async nextVaultId(owner: Address): Promise<bigint> {
    const f: Filter = { dataSize: VAULT.LEN, memcmp: [{ offset: 0, bytes: Uint8Array.of(DISC.VAULT) }, { offset: VAULT.OWNER, bytes: addrBytes(owner) }] };
    const accts = (await this.source.getProgramAccounts(this.cluster.programId, f)).filter((a) => matches(a, f));
    const vaults = await Promise.all(accts.map((a) => decodeVault(a, this.cluster.programId)));
    let id = vaults.filter((v) => v.owner === owner).reduce((m, v) => (v.vaultId >= m ? v.vaultId + 1n : m), 0n);
    // An address already occupied by an account of another format (older-format vault on devnet,
    // or SOL sent in advance) would make creation fail: skip it.
    for (let guard = 0; guard < 64; guard++) {
      const [pda] = await vaultPda(this.cluster.programId, owner, id);
      if (!(await this.source.getAccount(pda))) return id;
      id++;
    }
    throw new Error("Too many occupied vault addresses for this wallet");
  }
  /**
   * Cluster Unix clock, read from the Clock sysvar (the one the program compares
   * against a recovery deadline). Falls back to the local clock if the account is missing.
   */
  async unixTime(): Promise<bigint> {
    const a = await this.source.getAccount(CLOCK_SYSVAR);
    if (a && a.data.length >= 40) return new DataView(a.data.buffer, a.data.byteOffset).getBigInt64(32, true);
    return BigInt(Math.floor(Date.now() / 1000));
  }
  /** State of the vault's stake accounts, in v.stakes order. */
  async stakes(v: Vault): Promise<(StakeInfo & { index: number; address: Address })[]> {
    const epoch = await this.source.getEpoch();
    return Promise.all(
      v.stakes.map(async (s) => {
        const [address] = await stakePda(this.cluster.programId, v.address, s.generation);
        const a = await this.source.getAccount(address);
        // A stake account must be owned by the stake program.
        const info = decodeStakeAccount(a && a.owner === STAKE_PROGRAM ? a : null, epoch);
        return { ...info, index: s.index, address };
      }),
    );
  }
  /** Buffers still open for this vault (already revealed leaves), from both spaces (pqsig and pqrec). */
  async buffers(vault: Address): Promise<Buffer[]> {
    const one = async (disc: number, len: number) => {
      const f: Filter = { dataSize: len, memcmp: [{ offset: 0, bytes: Uint8Array.of(disc) }, { offset: PQSIG.VAULT, bytes: addrBytes(vault) }] };
      return (await this.source.getProgramAccounts(this.cluster.programId, f)).filter((a) => matches(a, f));
    };
    const [sig, rec] = await Promise.all([one(DISC.PQSIG, PQSIG.LEN), one(DISC.PQREC, PQREC.LEN)]);
    return [...sig, ...rec].map((a) => decodeBuffer(a, this.cluster.programId)).filter((b) => b.vault === vault);
  }
}
