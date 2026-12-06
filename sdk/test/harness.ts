/** Test bench: the REAL program binary and the REAL stake program, in LiteSVM. */
import { Clock, LiteSVM, FailedTransactionMetadata, type TransactionMetadata } from "litesvm";
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getTransactionEncoder,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BPF_LOADER_UPGRADEABLE,
  STAKE_PROGRAM,
  VaultClient,
  cluster,
  ix,
  programDataPda,
  programPdas,
  type AccountSource,
  type Filter,
  type RawAccount,
} from "../src/index.ts";
import { concat, u32le, u64le, u8, equalBytes } from "../src/bytes.ts";
import { addrBytes } from "../src/pda.ts";

const root = (p: string) => fileURLToPath(new URL(`../../program/${p}`, import.meta.url));
export const SOL = 1_000_000_000n;
export const PROGRAM_ID = address("QVau1t1111111111111111111111111111111111111");
export const LOCAL = cluster("localnet", PROGRAM_ID);
export const TX_LIMIT = 1232;
export const VOTE_PROGRAM = address("Vote111111111111111111111111111111111111111");

/** Beta cap: 100 SOL per vault. */
export const BETA_CAP = 100n * SOL;
export class Bench {
  svm: LiteSVM;
  client: VaultClient;
  admin!: KeyPairSigner;
  treasuryDest!: KeyPairSigner;
  sizes: Record<string, number> = {};
  private constructor() {
    this.svm = new LiteSVM();
    this.svm.addProgramFromFile(PROGRAM_ID, root("target/deploy/quantum_vault.so"));
    this.svm.addProgramFromFile(STAKE_PROGRAM, root("tests/fixtures/stake_mainnet-beta.so"));
    const svm = this.svm;
    const source: AccountSource = {
      async getAccount(a) {
        const r = svm.getAccount(a);
        if (!r.exists || r.lamports === 0n) return null;
        return { address: a, owner: r.programAddress, lamports: r.lamports, data: new Uint8Array(r.data) };
      },
      async getProgramAccounts(pid, f: Filter) {
        return svm
          .getProgramAccounts(pid)
          .map((r): RawAccount => ({ address: r.address, owner: r.programAddress, lamports: r.lamports, data: new Uint8Array(r.data) }))
          .filter((r) => r.data.length === f.dataSize && f.memcmp.every((m) => equalBytes(r.data.subarray(m.offset, m.offset + m.bytes.length), m.bytes)));
      },
      async getSlot() {
        return svm.getClock().slot;
      },
      async getGenesisHash() {
        return null;
      },
      async getEpoch() {
        return svm.getClock().epoch;
      },
    };
    this.client = new VaultClient(source, LOCAL);
  }

  static async create(fees = { createFee: SOL / 10n, commissionBps: 1_000, withdrawFeeBps: 20, depositCap: BETA_CAP }) {
    const b = new Bench();
    b.admin = await b.funded(10n * SOL);
    b.treasuryDest = await b.funded(SOL);
    const authority = await b.funded(10n * SOL);
    // ProgramData: [u32 = 3][u64 slot][u8 option = 1 @12][authority @13..45]
    const [pd] = await programDataPda(PROGRAM_ID);
    b.setAccount(pd, concat(u32le(3), u64le(0n), u8(1), addrBytes(authority.address)), BPF_LOADER_UPGRADEABLE, 10n * SOL);
    const p = await programPdas(PROGRAM_ID);
    b.ok(await b.send(authority, [ix.initConfig(p, { payer: authority.address, authority: authority.address, programData: pd, admin: b.admin.address, treasuryDestination: b.treasuryDest.address, ...fees })]));
    return b;
  }

  async funded(amount: bigint): Promise<KeyPairSigner> {
    const k = await generateKeyPairSigner();
    this.svm.airdrop(k.address, lamports(amount));
    return k;
  }
  setAccount(a: Address, data: Uint8Array, owner: Address, amount: bigint) {
    this.svm.setAccount({ address: a, data, executable: false, lamports: lamports(amount), programAddress: owner, space: BigInt(data.length) });
  }
  async addVoteAccount(): Promise<Address> {
    const a = (await generateKeyPairSigner()).address;
    this.setAccount(a, new Uint8Array(readFileSync(root("tests/fixtures/vote_account.bin"))), VOTE_PROGRAM, 10n * SOL);
    return a;
  }
  balance(a: Address) {
    return this.svm.getBalance(a) ?? 0n;
  }
  /** A v0 transaction signed by `payer` (and its other signers), size recorded. */
  async send(payer: KeyPairSigner, instructions: Instruction[], label?: string): Promise<TransactionMetadata | FailedTransactionMetadata> {
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => this.svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );
    const tx = await signTransactionMessageWithSigners(msg);
    const size = getTransactionEncoder().encode(tx).length;
    if (label) this.sizes[label] = Math.max(this.sizes[label] ?? 0, size);
    if (size > TX_LIMIT) throw new Error(`transaction too large: ${size} > ${TX_LIMIT}`);
    const r = this.svm.sendTransaction(tx);
    this.svm.expireBlockhash();
    return r;
  }
  /** Sends the steps of a flow, in order; stops at the first failure. */
  async run(payer: KeyPairSigner, steps: { label: string; instructions: Instruction[] }[], name = "tx") {
    const out = [];
    for (const s of steps) {
      const r = await this.send(payer, s.instructions, `${name}/${s.label}`);
      out.push(r);
      if (r instanceof FailedTransactionMetadata) break;
    }
    return out;
  }
  ok(r: TransactionMetadata | FailedTransactionMetadata) {
    if (r instanceof FailedTransactionMetadata) throw new Error(`transaction failed: ${r.toString()}\n${r.meta().logs().join("\n")}`);
    return r;
  }
  allOk(rs: (TransactionMetadata | FailedTransactionMetadata)[]) {
    rs.forEach((r) => this.ok(r));
    return rs;
  }
  /** Program custom error code (or null). */
  static customError(r: TransactionMetadata | FailedTransactionMetadata): number | null {
    if (!(r instanceof FailedTransactionMetadata)) return null;
    const m = r.toString().match(/Custom\((\d+)\)/);
    return m ? Number(m[1]) : -1;
  }
  /** LiteSVM does not advance the epoch with the slot: set the whole clock. */
  warpEpochs(n: bigint) {
    const c = this.svm.getClock();
    const per = this.svm.getEpochSchedule().slotsPerEpoch;
    this.svm.setClock(new Clock(c.slot + n * per, c.epochStartTimestamp, c.epoch + n, c.leaderScheduleEpoch + n, c.unixTimestamp + n * 172_800n));
    this.svm.expireBlockhash();
  }
}
