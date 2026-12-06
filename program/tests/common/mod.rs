//! Test bench: the REAL program (.so) executed in the Solana VM (Mollusk),
//! with real XMSS keys and signatures. The tests do not go through a
//! "host" build of the program.
#![allow(dead_code, clippy::too_many_arguments)]
use mollusk_svm::{Mollusk, MolluskContext, result::InstructionResult, result::ProgramResult};
use quantum_vault::{consts::*, message, processor::tag};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_xmss::hazmat::SecretKey;
use std::collections::HashMap;

pub const PROGRAM: Pubkey = Pubkey::new_from_array([7; 32]);
pub const SYSTEM: Pubkey = Pubkey::new_from_array([0; 32]);
pub const LOADER: Pubkey = Pubkey::new_from_array(BPF_LOADER_UPGRADEABLE);
pub const SOL: u64 = 1_000_000_000;
pub const CREATE_FEE: u64 = SOL / 10; // 0.1 SOL
pub const COMMISSION_BPS: u16 = 1_000;
pub const WITHDRAW_BPS: u16 = 20; // 0.2%
/// Size of the signature head (the "write" tx, measured empirically).
pub const CHUNK: usize = 897;
pub const FAR: u64 = 1 << 40; // distant expiry (survives epoch warps)
pub const STAKE: Pubkey = Pubkey::new_from_array(STAKE_PROGRAM);
pub const VOTE_PROGRAM: Pubkey = solana_vote_interface::program::ID;

pub type Ctx = MolluskContext<HashMap<Pubkey, Account>>;

/// `Custom(n)` error code returned by the program, otherwise None.
pub fn code(r: &InstructionResult) -> Option<u32> {
    match &r.program_result {
        ProgramResult::Failure(e) => {
            let s = format!("{e:?}");
            s.strip_prefix("Custom(")?.strip_suffix(')')?.parse().ok()
        }
        _ => None,
    }
}
#[track_caller]
pub fn ok(r: &InstructionResult) {
    assert!(matches!(r.program_result, ProgramResult::Success), "expected OK, got {:?}", r.program_result);
}
#[track_caller]
pub fn fails_with(r: &InstructionResult, e: quantum_vault::error::VaultError) {
    assert_eq!(code(r), Some(e as u32), "expected {e:?}, got {:?}", r.program_result);
}
#[track_caller]
pub fn fails(r: &InstructionResult) {
    assert!(!matches!(r.program_result, ProgramResult::Success), "should have failed");
}

// ---------- XMSS ----------

/// Deterministic fill (tests only): keccak(label ‖ counter).
fn det_fill(label: &[u8], ctr: &mut u64, buf: &mut [u8]) {
    use sha3::{Digest, Keccak256};
    for chunk in buf.chunks_mut(32) {
        let h = Keccak256::new().chain_update(label).chain_update(ctr.to_le_bytes()).finalize();
        chunk.copy_from_slice(&h[..chunk.len()]);
        *ctr += 1;
    }
}

pub struct PqKey {
    sk: SecretKey,
    pub pk: [u8; PQ_PUBLIC_KEY_LEN],
}
impl PqKey {
    pub fn new(seed: u8) -> Self {
        let mut ctr = 0;
        let sk = SecretKey::generate(|b| {
            det_fill(&[b'k', seed], &mut ctr, b);
            Ok(())
        })
        .unwrap();
        let pk = *sk.verifying_key().as_bytes();
        Self { sk, pk }
    }
    pub fn sign(&self, leaf: u32, digest: &[u8; 32]) -> Vec<u8> {
        let mut ctr = 0;
        let mut label = b"salt".to_vec();
        label.extend_from_slice(&leaf.to_le_bytes());
        label.extend_from_slice(digest);
        self.sk
            .sign_at(leaf, digest, |b| {
                det_fill(&label, &mut ctr, b);
                Ok(())
            })
            .unwrap()
            .as_bytes()
            .to_vec()
    }
}

// ---------- PDA ----------

pub fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[SEED_CONFIG], &PROGRAM).0
}
pub fn treasury_pda() -> Pubkey {
    Pubkey::find_program_address(&[SEED_TREASURY], &PROGRAM).0
}
pub fn vault_pda(owner: &Pubkey, id: u64) -> Pubkey {
    Pubkey::find_program_address(&[SEED_VAULT, owner.as_ref(), &id.to_le_bytes()], &PROGRAM).0
}
pub fn keccak(b: &[u8]) -> [u8; 32] {
    use sha3::{Digest, Keccak256};
    Keccak256::digest(b).into()
}
/// Signature buffer: address bound to the content of the signature head.
pub fn buffer_pda(vault: &Pubkey, nonce: u64, head: &[u8]) -> Pubkey {
    Pubkey::find_program_address(&[SEED_PQSIG, vault.as_ref(), &nonce.to_le_bytes(), &keccak(head)], &PROGRAM).0
}
pub fn stake_pda(vault: &Pubkey, generation: u32) -> Pubkey {
    Pubkey::find_program_address(&[SEED_STAKE, vault.as_ref(), &generation.to_le_bytes()], &PROGRAM).0
}
/// Valid vote account (VoteStateV4), like validators' ones.
pub fn vote_account() -> Account {
    use solana_vote_interface::state::{VoteInit, VoteStateV4, VoteStateVersions};
    let node = Pubkey::new_unique();
    let init = VoteInit { node_pubkey: node, authorized_voter: node, authorized_withdrawer: node, commission: 5 };
    let vs = VoteStateV4::new_with_defaults(&Pubkey::new_unique(), &init, &Default::default());
    let mut data = vec![0u8; VoteStateV4::size_of()];
    bincode::serialize_into(&mut data[..], &VoteStateVersions::V4(Box::new(vs))).unwrap();
    Account { lamports: 10 * SOL, data, owner: VOTE_PROGRAM, executable: false, rent_epoch: 0 }
}
pub fn program_data_pda() -> Pubkey {
    Pubkey::find_program_address(&[PROGRAM.as_ref()], &LOADER).0
}

// ---------- Instructions ----------

fn w(k: Pubkey) -> AccountMeta {
    AccountMeta::new(k, false)
}
fn ws(k: Pubkey) -> AccountMeta {
    AccountMeta::new(k, true)
}
fn r(k: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(k, false)
}
fn rs(k: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(k, true)
}
pub fn ix(data: Vec<u8>, accounts: Vec<AccountMeta>) -> Instruction {
    Instruction { program_id: PROGRAM, accounts, data }
}

/// Existing tests run without a cap (u64::MAX); cap tests use ix_init_config_cap.
pub fn ix_init_config(payer: Pubkey, authority: Pubkey, admin: Pubkey, dest: Pubkey, fees: (u64, u16, u16)) -> Instruction {
    ix_init_config_cap(payer, authority, admin, dest, fees, u64::MAX)
}
pub fn ix_init_config_cap(payer: Pubkey, authority: Pubkey, admin: Pubkey, dest: Pubkey, fees: (u64, u16, u16), cap: u64) -> Instruction {
    let mut d = vec![tag::INIT_CONFIG];
    d.extend_from_slice(admin.as_ref());
    d.extend_from_slice(dest.as_ref());
    d.extend_from_slice(&fees.0.to_le_bytes());
    d.extend_from_slice(&fees.1.to_le_bytes());
    d.extend_from_slice(&fees.2.to_le_bytes());
    d.extend_from_slice(&cap.to_le_bytes());
    ix(d, vec![ws(payer), rs(authority), w(config_pda()), w(treasury_pda()), r(program_data_pda()), r(SYSTEM)])
}
pub fn ix_set_fees(admin: Pubkey, fees: (u64, u16, u16)) -> Instruction {
    let mut d = vec![tag::SET_FEES];
    d.extend_from_slice(&fees.0.to_le_bytes());
    d.extend_from_slice(&fees.1.to_le_bytes());
    d.extend_from_slice(&fees.2.to_le_bytes());
    ix(d, vec![rs(admin), w(config_pda())])
}
pub fn ix_withdraw_treasury(admin: Pubkey, dest: Pubkey, amount: u64) -> Instruction {
    let mut d = vec![tag::WITHDRAW_TREASURY];
    d.extend_from_slice(&amount.to_le_bytes());
    ix(d, vec![rs(admin), r(config_pda()), w(treasury_pda()), w(dest)])
}
/// Creation message signed by the registered key (proof of possession).
pub fn create_digest(vault: &Pubkey, pk: &[u8], expiry: u64) -> [u8; 32] {
    message::digest(&PROGRAM.to_bytes(), &vault.to_bytes(), message::ACTION_CREATE, 0, expiry, 0, pk)
}
pub fn ix_write_new(owner: Pubkey, id: u64, head: &[u8]) -> Instruction {
    let mut d = vec![tag::WRITE_PQ_SIG_NEW];
    d.extend_from_slice(&id.to_le_bytes());
    d.extend_from_slice(head);
    let v = vault_pda(&owner, id);
    ix(d, vec![ws(owner), r(v), w(buffer_pda(&v, 0, head)), r(SYSTEM)])
}
pub fn ix_create_vault(owner: Pubkey, id: u64, pk: &[u8], max_fee: u64, expiry: u64, head: &[u8], tail: &[u8]) -> Instruction {
    let mut d = vec![tag::CREATE_VAULT];
    d.extend_from_slice(&id.to_le_bytes());
    d.extend_from_slice(pk);
    d.extend_from_slice(&max_fee.to_le_bytes());
    d.extend_from_slice(&expiry.to_le_bytes());
    d.extend_from_slice(tail);
    let v = vault_pda(&owner, id);
    ix(d, vec![ws(owner), w(v), w(buffer_pda(&v, 0, head)), r(config_pda()), w(treasury_pda()), r(SYSTEM)])
}
/// Rotation: buffers for both keys (same nonce), then the instruction.
pub fn ix_rotate(owner: Pubkey, vault: Pubkey, a: &Action, old_sig: &[u8], new_sig: &[u8]) -> Instruction {
    let mut d = vec![tag::ROTATE_KEY];
    d.extend_from_slice(&a.nonce.to_le_bytes());
    d.extend_from_slice(&a.expiry.to_le_bytes());
    d.extend_from_slice(&a.max_fee_bps.to_le_bytes());
    d.extend_from_slice(&a.params);
    let (oh, ot) = old_sig.split_at(CHUNK);
    let (nh, nt) = new_sig.split_at(CHUNK);
    d.extend_from_slice(&(ot.len() as u16).to_le_bytes());
    d.extend_from_slice(ot);
    d.extend_from_slice(nt);
    ix(d, vec![ws(owner), w(vault), w(buffer_pda(&vault, a.nonce, oh)), w(buffer_pda(&vault, a.nonce, nh))])
}
pub fn ix_deposit(from: Pubkey, vault: Pubkey, amount: u64) -> Instruction {
    let mut d = vec![tag::DEPOSIT];
    d.extend_from_slice(&amount.to_le_bytes());
    ix(d, vec![ws(from), w(vault), r(config_pda()), r(SYSTEM)])
}
pub fn ix_set_deposit_cap(admin: Pubkey, cap: u64) -> Instruction {
    let mut d = vec![tag::SET_DEPOSIT_CAP];
    d.extend_from_slice(&cap.to_le_bytes());
    ix(d, vec![rs(admin), w(config_pda())])
}
pub fn ix_write(owner: Pubkey, vault: Pubkey, nonce: u64, head: &[u8]) -> Instruction {
    let mut d = vec![tag::WRITE_PQ_SIG];
    d.extend_from_slice(&nonce.to_le_bytes());
    d.extend_from_slice(head);
    ix(d, vec![ws(owner), r(vault), w(buffer_pda(&vault, nonce, head)), r(SYSTEM)])
}
pub fn ix_reclaim_at(vault: Pubkey, index: u8, stake: Pubkey) -> Instruction {
    ix(vec![tag::RECLAIM_STAKE, index], vec![w(vault), w(stake), r(config_pda()), w(treasury_pda()), r(STAKE)])
}
pub fn ix_close_buffer(owner: Pubkey, vault: Pubkey, buffer: Pubkey) -> Instruction {
    ix(vec![tag::CLOSE_PQ_BUFFER], vec![ws(owner), r(vault), w(buffer)])
}

/// A PQ action: signed header + action parameters.
#[derive(Clone)]
pub struct Action {
    pub tag: u8,
    pub nonce: u64,
    pub expiry: u64,
    pub max_fee_bps: u16,
    pub params: Vec<u8>,
}
impl Action {
    pub fn withdraw(nonce: u64, amount: u64, dest: Pubkey) -> Self {
        let mut p = amount.to_le_bytes().to_vec();
        p.extend_from_slice(dest.as_ref());
        Self { tag: tag::WITHDRAW, nonce, expiry: FAR, max_fee_bps: WITHDRAW_BPS, params: p }
    }
    pub fn rotate(nonce: u64, new_pk: &[u8]) -> Self {
        Self { tag: tag::ROTATE_KEY, nonce, expiry: FAR, max_fee_bps: 0, params: new_pk.to_vec() }
    }
    pub fn stake(nonce: u64, index: u8, amount: u64, vote: Pubkey) -> Self {
        let mut p = vec![index];
        p.extend_from_slice(&amount.to_le_bytes());
        p.extend_from_slice(vote.as_ref());
        Self { tag: tag::STAKE, nonce, expiry: FAR, max_fee_bps: COMMISSION_BPS, params: p }
    }
    pub fn deactivate(nonce: u64, index: u8) -> Self {
        Self { tag: tag::DEACTIVATE, nonce, expiry: FAR, max_fee_bps: 0, params: vec![index] }
    }
    pub fn close(nonce: u64, dest: Pubkey) -> Self {
        Self { tag: tag::CLOSE_VAULT, nonce, expiry: FAR, max_fee_bps: WITHDRAW_BPS, params: dest.as_ref().to_vec() }
    }
    pub fn digest(&self, vault: &Pubkey) -> [u8; 32] {
        message::digest(&PROGRAM.to_bytes(), &vault.to_bytes(), self.tag, self.nonce, self.expiry, self.max_fee_bps, &self.params)
    }
    /// Execution instruction carrying the final chunk of the signature.
    pub fn exec_ix(&self, owner: Pubkey, vault: Pubkey, buffer: Pubkey, tail: &[u8]) -> Instruction {
        let mut d = vec![self.tag];
        d.extend_from_slice(&self.nonce.to_le_bytes());
        d.extend_from_slice(&self.expiry.to_le_bytes());
        d.extend_from_slice(&self.max_fee_bps.to_le_bytes());
        d.extend_from_slice(&self.params);
        d.extend_from_slice(tail);
        assert_ne!(self.tag, tag::ROTATE_KEY, "rotation: use H::rotate");
        if self.tag == tag::STAKE {
            let vote = Pubkey::try_from(&self.params[9..41]).unwrap();
            let stk = Pubkey::default(); // replaced by H::exec_sig (generation read from the vault)
            return ix(d, vec![ws(owner), w(vault), w(buffer), w(stk), r(vote), r(config_pda()), r(STAKE), r(SYSTEM)]);
        }
        if self.tag == tag::DEACTIVATE {
            return ix(d, vec![ws(owner), w(vault), w(buffer), w(Pubkey::default()), r(STAKE)]);
        }
        let dest = Pubkey::try_from(&self.params[self.params.len() - 32..]).unwrap();
        ix(d, vec![ws(owner), w(vault), w(buffer), w(dest), r(config_pda()), w(treasury_pda())])
    }
}

// ---------- Harness ----------

pub struct H {
    pub ctx: Ctx,
    pub admin: Pubkey,
    pub upgrade_authority: Pubkey,
    pub treasury_dest: Pubkey,
}

pub fn system_account(lamports: u64) -> Account {
    Account { lamports, data: vec![], owner: SYSTEM, executable: false, rent_epoch: 0 }
}

impl H {
    /// Program deployed, config initialized with the default fees.
    pub fn new() -> Self {
        let h = Self::bare();
        let (payer, auth, admin, dest) = (h.funded(10 * SOL), h.upgrade_authority, h.admin, h.treasury_dest);
        ok(&h.run(&ix_init_config(payer, auth, admin, dest, (CREATE_FEE, COMMISSION_BPS, WITHDRAW_BPS))));
        h
    }
    /// Program deployed, config NOT initialized.
    pub fn bare() -> Self {
        let mut mollusk = Mollusk::new(&PROGRAM, "quantum_vault");
        // REAL stake program (mainnet dump of 2026-12-05, identical to devnet).
        mollusk.add_program(&STAKE, "stake_mainnet-beta");
        let ctx = mollusk.with_context(HashMap::new());
        let upgrade_authority = Pubkey::new_unique();
        let mut pd = vec![0u8; 45];
        pd[0..4].copy_from_slice(&3u32.to_le_bytes());
        pd[12] = 1;
        pd[13..45].copy_from_slice(upgrade_authority.as_ref());
        let pd_acc = Account { lamports: SOL, data: pd, owner: LOADER, executable: false, rent_epoch: 0 };
        ctx.account_store.borrow_mut().insert(program_data_pda(), pd_acc);
        let h = Self { ctx, admin: Pubkey::new_unique(), upgrade_authority, treasury_dest: Pubkey::new_unique() };
        h.set(h.admin, system_account(SOL));
        h.set(h.upgrade_authority, system_account(SOL));
        h.set(h.treasury_dest, system_account(SOL));
        h
    }
    /// Executes as a transaction. Like the real runtime, accounts that drop
    /// to 0 lamports are purged at the end of the transaction (Mollusk would keep them).
    /// Several instructions in ONE transaction: purge only at the end.
    pub fn run_tx(&self, ixs: &[Instruction]) -> Vec<InstructionResult> {
        let out = ixs.iter().map(|i| self.ctx.process_instruction(i)).collect();
        self.ctx.account_store.borrow_mut().retain(|_, a| a.lamports > 0 || a.executable);
        out
    }
    pub fn run(&self, ix: &Instruction) -> InstructionResult {
        let r = self.ctx.process_instruction(ix);
        self.ctx.account_store.borrow_mut().retain(|_, a| a.lamports > 0 || a.executable);
        r
    }
    pub fn funded(&self, lamports: u64) -> Pubkey {
        let k = Pubkey::new_unique();
        self.set(k, system_account(lamports));
        k
    }
    pub fn set(&self, k: Pubkey, a: Account) {
        self.ctx.account_store.borrow_mut().insert(k, a);
    }
    pub fn get(&self, k: &Pubkey) -> Option<Account> {
        self.ctx.account_store.borrow().get(k).cloned()
    }
    pub fn lamports(&self, k: &Pubkey) -> u64 {
        self.get(k).map(|a| a.lamports).unwrap_or(0)
    }
    pub fn rent(&self, len: usize) -> u64 {
        self.ctx.mollusk.rent().minimum_balance(len)
    }
    pub fn warp(&mut self, slot: u64) {
        self.ctx.mollusk.warp_to_slot(slot);
    }
    pub fn epoch(&self) -> u64 {
        self.ctx.mollusk.clock().epoch
    }
    /// Advances to the first slot of the current epoch + n.
    pub fn warp_epochs(&mut self, n: u64) {
        let e = self.epoch() + n;
        let slot = self.ctx.mollusk.sysvars().epoch_schedule.get_first_slot_in_epoch(e);
        self.warp(slot);
    }
    pub fn vault_u32(&self, v: &Pubkey, off: usize) -> u32 {
        u32::from_le_bytes(self.get(v).unwrap().data[off..off + 4].try_into().unwrap())
    }
    pub fn vault_u64(&self, v: &Pubkey, off: usize) -> u64 {
        u64::from_le_bytes(self.get(v).unwrap().data[off..off + 8].try_into().unwrap())
    }

    /// The two creation instructions (proof buffer, then create_vault).
    pub fn create_ixs(&self, owner: Pubkey, id: u64, key: &PqKey, leaf: u32, max_fee: u64) -> (Instruction, Instruction) {
        let v = vault_pda(&owner, id);
        let sig = key.sign(leaf, &create_digest(&v, &key.pk, FAR));
        let (head, tail) = sig.split_at(CHUNK);
        (ix_write_new(owner, id, head), ix_create_vault(owner, id, &key.pk, max_fee, FAR, head, tail))
    }
    pub fn create(&self, owner: Pubkey, id: u64, key: &PqKey, leaf: u32, max_fee: u64) -> InstructionResult {
        let (a, b) = self.create_ixs(owner, id, key, leaf, max_fee);
        let r1 = self.run(&a);
        if !matches!(r1.program_result, ProgramResult::Success) {
            return r1;
        }
        self.run(&b)
    }
    /// Rotation signed by the old key (leaf `old_leaf`) and the new one (`new_leaf`).
    pub fn rotate(&self, owner: Pubkey, vault: Pubkey, nonce: u64, old: &PqKey, old_leaf: u32, new: &PqKey, new_leaf: u32) -> InstructionResult {
        let a = Action::rotate(nonce, &new.pk);
        let d = a.digest(&vault);
        let (os, ns) = (old.sign(old_leaf, &d), new.sign(new_leaf, &d));
        for s in [&os, &ns] {
            let r = self.run(&ix_write(owner, vault, nonce, &s[..CHUNK]));
            if !matches!(r.program_result, ProgramResult::Success) {
                return r;
            }
        }
        self.run(&ix_rotate(owner, vault, &a, &os, &ns))
    }

    /// Funded owner + created vault (key `key`, proof on leaf 0) + deposit.
    pub fn vault(&self, key: &PqKey, deposit: u64) -> (Pubkey, Pubkey) {
        let owner = self.funded(1_000 * SOL);
        ok(&self.create(owner, 0, key, 0, CREATE_FEE));
        let v = vault_pda(&owner, 0);
        if deposit > 0 {
            ok(&self.run(&ix_deposit(owner, v, deposit)));
        }
        (owner, v)
    }

    /// Two-tx flow: tx 1 writes the first 897 bytes, tx 2 executes with the rest.
    pub fn exec_sig(&self, owner: Pubkey, vault: Pubkey, a: &Action, sig: &[u8]) -> InstructionResult {
        let (head, tail) = sig.split_at(CHUNK);
        let w1 = self.run(&ix_write(owner, vault, a.nonce, head));
        if !matches!(w1.program_result, ProgramResult::Success) {
            return w1;
        }
        let mut i = a.exec_ix(owner, vault, buffer_pda(&vault, a.nonce, head), tail);
        if a.tag == tag::STAKE {
            i.accounts[3].pubkey = self.next_stake_addr(&vault);
        } else if a.tag == tag::DEACTIVATE {
            i.accounts[3].pubkey = self.stake_addr(&vault, a.params[0]);
        }
        self.run(&i)
    }
    /// Address of the stake account in slot `index` (stored generation).
    pub fn stake_addr(&self, vault: &Pubkey, index: u8) -> Pubkey {
        stake_pda(vault, self.vault_u32(vault, quantum_vault::state::vault::GENS + 4 * index as usize))
    }
    /// Address the next stake will receive.
    pub fn next_stake_addr(&self, vault: &Pubkey) -> Pubkey {
        stake_pda(vault, self.vault_u32(vault, quantum_vault::state::vault::NEXT_GEN))
    }
    pub fn ix_reclaim(&self, vault: Pubkey, index: u8) -> Instruction {
        ix_reclaim_at(vault, index, self.stake_addr(&vault, index))
    }
    /// Signs `a` with `key` at leaf `leaf`, then executes.
    pub fn exec(&self, owner: Pubkey, vault: Pubkey, key: &PqKey, leaf: u32, a: &Action) -> InstructionResult {
        let sig = key.sign(leaf, &a.digest(&vault));
        self.exec_sig(owner, vault, a, &sig)
    }
}

// ---------- Recovery ----------

/// Recovery buffer: the address includes the payer (found in a security review).
pub fn rec_buffer_pda(vault: &Pubkey, nonce: u64, head: &[u8], payer: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[SEED_PQREC, vault.as_ref(), &nonce.to_le_bytes(), &keccak(head), payer.as_ref()], &PROGRAM).0
}
pub fn ix_write_rec(payer: Pubkey, vault: Pubkey, nonce: u64, head: &[u8]) -> Instruction {
    let mut d = vec![tag::WRITE_PQ_REC];
    d.extend_from_slice(&nonce.to_le_bytes());
    d.extend_from_slice(head);
    ix(d, vec![ws(payer), r(vault), w(rec_buffer_pda(&vault, nonce, head, &payer)), r(SYSTEM)])
}
pub fn ix_close_rec(payer: Pubkey, vault: Pubkey, buffer: Pubkey) -> Instruction {
    ix(vec![tag::CLOSE_PQ_REC], vec![ws(payer), r(vault), w(buffer)])
}
pub fn ix_finish_recovery(vault: Pubkey) -> Instruction {
    ix(vec![tag::FINISH_RECOVERY], vec![w(vault)])
}
fn header(tag: u8, nonce: u64, expiry: u64) -> Vec<u8> {
    let mut d = vec![tag];
    d.extend_from_slice(&nonce.to_le_bytes());
    d.extend_from_slice(&expiry.to_le_bytes());
    d.extend_from_slice(&0u16.to_le_bytes());
    d
}
pub fn set_recovery_digest(vault: &Pubkey, nonce: u64, expiry: u64, rec_pk: &[u8]) -> [u8; 32] {
    message::digest(&PROGRAM.to_bytes(), &vault.to_bytes(), message::ACTION_SET_RECOVERY, nonce, expiry, 0, rec_pk)
}
pub fn start_params(new_auth: &Pubkey, new_pk: &[u8]) -> Vec<u8> {
    let mut p = new_auth.as_ref().to_vec();
    p.extend_from_slice(new_pk);
    p
}
pub fn start_digest(vault: &Pubkey, nonce: u64, expiry: u64, params: &[u8]) -> [u8; 32] {
    message::digest(&PROGRAM.to_bytes(), &vault.to_bytes(), message::ACTION_START_RECOVERY, nonce, expiry, 0, params)
}
pub fn cancel_digest(vault: &Pubkey, nonce: u64, expiry: u64) -> [u8; 32] {
    message::digest(&PROGRAM.to_bytes(), &vault.to_bytes(), message::ACTION_CANCEL_RECOVERY, nonce, expiry, 0, &[])
}
/// set_recovery: `rec_sig` None = removal (zeroed key, no second buffer).
pub fn ix_set_recovery(owner: Pubkey, vault: Pubkey, nonce: u64, rec_pk: &[u8; PQ_PUBLIC_KEY_LEN], main_sig: &[u8], rec_sig: Option<&[u8]>) -> Instruction {
    let mut d = header(tag::SET_RECOVERY, nonce, FAR);
    d.extend_from_slice(rec_pk);
    let (mh, mt) = main_sig.split_at(CHUNK);
    d.extend_from_slice(&(mt.len() as u16).to_le_bytes());
    d.extend_from_slice(mt);
    let mut acc = vec![ws(owner), w(vault), w(buffer_pda(&vault, nonce, mh))];
    if let Some(rs) = rec_sig {
        let (rh, rt) = rs.split_at(CHUNK);
        d.extend_from_slice(rt);
        acc.push(w(buffer_pda(&vault, nonce, rh)));
    }
    ix(d, acc)
}
pub fn ix_start_recovery(new_auth: Pubkey, vault: Pubkey, nonce: u64, expiry: u64, params: &[u8], rec_sig: &[u8], new_sig: &[u8]) -> Instruction {
    let mut d = header(tag::START_RECOVERY, nonce, expiry);
    d.extend_from_slice(params);
    let (rh, rt) = rec_sig.split_at(CHUNK);
    let (nh, nt) = new_sig.split_at(CHUNK);
    d.extend_from_slice(&(rt.len() as u16).to_le_bytes());
    d.extend_from_slice(rt);
    d.extend_from_slice(nt);
    ix(d, vec![ws(new_auth), w(vault), w(rec_buffer_pda(&vault, nonce, rh, &new_auth)), w(rec_buffer_pda(&vault, nonce, nh, &new_auth))])
}
pub fn ix_cancel_recovery(payer: Pubkey, vault: Pubkey, nonce: u64, expiry: u64, sig: &[u8]) -> Instruction {
    let mut d = header(tag::CANCEL_RECOVERY, nonce, expiry);
    let (h, t) = sig.split_at(CHUNK);
    d.extend_from_slice(t);
    ix(d, vec![ws(payer), w(vault), w(rec_buffer_pda(&vault, nonce, h, &payer))])
}

fn success(r: &InstructionResult) -> bool {
    matches!(r.program_result, ProgramResult::Success)
}

impl H {
    pub fn set_time(&mut self, unix: i64) {
        self.ctx.mollusk.sysvars_mut().clock.unix_timestamp = unix;
    }
    pub fn time(&self) -> i64 {
        self.ctx.mollusk.sysvars().clock.unix_timestamp
    }
    /// Registers (or replaces) the recovery key: main key at `main_leaf`, `rec` proof at `rec_leaf`.
    pub fn set_recovery(&self, owner: Pubkey, vault: Pubkey, nonce: u64, main: &PqKey, main_leaf: u32, rec: Option<(&PqKey, u32)>) -> InstructionResult {
        let pk = rec.map(|(k, _)| k.pk).unwrap_or([0u8; PQ_PUBLIC_KEY_LEN]);
        let d = set_recovery_digest(&vault, nonce, FAR, &pk);
        let ms = main.sign(main_leaf, &d);
        let rs = rec.map(|(k, l)| k.sign(l, &d));
        let r = self.run(&ix_write(owner, vault, nonce, &ms[..CHUNK]));
        if !success(&r) {
            return r;
        }
        if let Some(s) = &rs {
            let r = self.run(&ix_write(owner, vault, nonce, &s[..CHUNK]));
            if !success(&r) {
                return r;
            }
        }
        self.run(&ix_set_recovery(owner, vault, nonce, &pk, &ms, rs.as_deref()))
    }
    /// Recovery request by `new_auth`: recovery key at `rec_leaf`, new key at `new_leaf`.
    pub fn start_recovery(&self, new_auth: Pubkey, vault: Pubkey, nonce: u64, rec: &PqKey, rec_leaf: u32, new: &PqKey, new_leaf: u32) -> InstructionResult {
        let p = start_params(&new_auth, &new.pk);
        let d = start_digest(&vault, nonce, FAR, &p);
        let (rs, ns) = (rec.sign(rec_leaf, &d), new.sign(new_leaf, &d));
        for s in [&rs, &ns] {
            let r = self.run(&ix_write_rec(new_auth, vault, nonce, &s[..CHUNK]));
            if !success(&r) {
                return r;
            }
        }
        self.run(&ix_start_recovery(new_auth, vault, nonce, FAR, &p, &rs, &ns))
    }
    /// Cancellation by the main key alone; `payer` can be any account.
    pub fn cancel_recovery(&self, payer: Pubkey, vault: Pubkey, nonce: u64, main: &PqKey, leaf: u32) -> InstructionResult {
        let s = main.sign(leaf, &cancel_digest(&vault, nonce, FAR));
        let r = self.run(&ix_write_rec(payer, vault, nonce, &s[..CHUNK]));
        if !success(&r) {
            return r;
        }
        self.run(&ix_cancel_recovery(payer, vault, nonce, FAR, &s))
    }
}
