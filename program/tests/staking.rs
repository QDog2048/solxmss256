//! Phase 2: native staking against the REAL deployed stake program.
mod common;
use common::*;
use quantum_vault::{error::VaultError as E, state::vault as V};
use solana_pubkey::Pubkey;
use solana_stake_interface::state::StakeStateV2;

fn principal(h: &H, v: &Pubkey, i: usize) -> u64 {
    h.vault_u64(v, V::PRINCIPALS + 8 * i)
}
fn mask(h: &H, v: &Pubkey) -> u8 {
    h.get(v).unwrap().data[V::STAKE_MASK]
}
fn stake_state(h: &H, k: &Pubkey) -> StakeStateV2 {
    bincode::deserialize(&h.get(k).unwrap().data).unwrap()
}

struct S {
    h: H,
    key: PqKey,
    owner: Pubkey,
    v: Pubkey,
    vote: Pubkey,
    leaf: u32,
    nonce: u64,
}
impl S {
    fn new(deposit: u64) -> Self {
        let h = H::new();
        let key = PqKey::new(1);
        let (owner, v) = h.vault(&key, deposit);
        let vote = Pubkey::new_unique();
        h.set(vote, vote_account());
        Self { h, key, owner, v, vote, leaf: 1, nonce: 0 }
    }
    /// Executes an action signed with the next leaf; advances nonce/leaf on success.
    fn act(&mut self, a: Action) -> mollusk_svm::result::InstructionResult {
        let r = self.h.exec(self.owner, self.v, &self.key, self.leaf, &a);
        self.leaf += 1;
        if code(&r).is_none() && matches!(r.program_result, mollusk_svm::result::ProgramResult::Success) {
            self.nonce += 1;
        }
        r
    }
    fn stake(&mut self, index: u8, amount: u64) -> mollusk_svm::result::InstructionResult {
        let a = Action::stake(self.nonce, index, amount, self.vote);
        self.act(a)
    }
    fn deactivate(&mut self, index: u8) -> mollusk_svm::result::InstructionResult {
        let a = Action::deactivate(self.nonce, index);
        self.act(a)
    }
}

#[test]
fn stake_delegates_with_vault_as_sole_authority() {
    let mut s = S::new(10 * SOL);
    let (v0, o0) = (s.h.lamports(&s.v), s.h.lamports(&s.owner));
    let r = s.stake(0, 3 * SOL);
    ok(&r);
    eprintln!("CU stake (XMSS + creation + Initialize + Delegate): {}", r.compute_units_consumed);
    let stk = s.h.stake_addr(&s.v, 0);
    assert_eq!(stk, stake_pda(&s.v, 0));
    let rent = s.h.rent(200);
    let acc = s.h.get(&stk).unwrap();
    assert_eq!(acc.owner, STAKE);
    assert_eq!(acc.lamports, 3 * SOL + rent);
    assert_eq!(s.h.lamports(&s.v), v0 - 3 * SOL);
    assert_eq!(s.h.lamports(&s.owner), o0 - rent); // stake account rent paid by the wallet
    match stake_state(&s.h, &stk) {
        StakeStateV2::Stake(meta, st, _) => {
            assert_eq!(meta.authorized.staker, s.v);
            assert_eq!(meta.authorized.withdrawer, s.v);
            assert_eq!(meta.lockup, Default::default()); // neither lockup nor custodian
            assert_eq!(st.delegation.voter_pubkey, s.vote);
            assert_eq!(st.delegation.stake, 3 * SOL);
        }
        other => panic!("unexpected state: {other:?}"),
    }
    assert_eq!(mask(&s.h, &s.v), 1);
    assert_eq!(principal(&s.h, &s.v, 0), 3 * SOL + rent);
}

#[test]
fn stake_rules() {
    let mut s = S::new(20 * SOL);
    // Below the network minimum (1 SOL), rejected by the stake program itself.
    fails(&s.stake(0, SOL / 2));
    // Slot out of range.
    fails_with(&s.stake(8, 2 * SOL), E::InvalidInstruction);
    ok(&s.stake(0, 2 * SOL));
    // Slot already in use.
    fails_with(&s.stake(0, 2 * SOL), E::StakeSlotUsed);
    ok(&s.stake(1, 2 * SOL));
    assert_eq!(mask(&s.h, &s.v), 0b11);
    // The vault does not go below rent.
    let all = s.h.lamports(&s.v);
    fails_with(&s.stake(2, all), E::BelowRentExemption);
    // A fake vote account is rejected by the stake program.
    let fake = s.h.funded(SOL);
    s.vote = fake;
    fails(&s.stake(2, 2 * SOL));
}

#[test]
fn stake_params_are_signed() {
    let s = S::new(10 * SOL);
    let other_vote = Pubkey::new_unique();
    s.h.set(other_vote, vote_account());
    let signed = Action::stake(0, 0, 2 * SOL, s.vote);
    let sig = s.key.sign(1, &signed.digest(&s.v));
    for forged in [Action::stake(0, 0, 5 * SOL, s.vote), Action::stake(0, 0, 2 * SOL, other_vote), Action::stake(0, 1, 2 * SOL, s.vote)] {
        fails_with(&s.h.exec_sig(s.owner, s.v, &forged, &sig), E::InvalidPqSignature);
    }
    // Vote account in the parameters ≠ account passed.
    let mut i = signed.exec_ix(s.owner, s.v, buffer_pda(&s.v, 0, &sig[..CHUNK]), &sig[CHUNK..]);
    i.accounts[4].pubkey = other_vote;
    fails_with(&s.h.run(&i), E::WrongAddress);
    ok(&s.h.exec_sig(s.owner, s.v, &signed, &sig));
}

#[test]
fn commission_is_capped_by_user_and_frozen_at_stake_time() {
    let mut s = S::new(20 * SOL);
    // The admin raises the commission above the signed max: stake rejected.
    ok(&s.h.run(&ix_set_fees(s.h.admin, (CREATE_FEE, 1_500, WITHDRAW_BPS))));
    fails_with(&s.stake(0, 2 * SOL), E::FeeAboveUserMax);
    ok(&s.h.run(&ix_set_fees(s.h.admin, (CREATE_FEE, COMMISSION_BPS, WITHDRAW_BPS))));
    ok(&s.stake(0, 2 * SOL));
    assert_eq!(s.h.get(&s.v).unwrap().data[V::COMMISSIONS..V::COMMISSIONS + 2], COMMISSION_BPS.to_le_bytes());
}

/// Full cycle: stake → rewards → deactivation → reclaim.
fn full_cycle(rewards: u64, later_commission: Option<u16>) -> (u64, u64) {
    let mut s = S::new(10 * SOL);
    ok(&s.stake(0, 4 * SOL));
    let stk = s.h.stake_addr(&s.v, 0);
    let p = principal(&s.h, &s.v, 0);
    s.h.warp_epochs(3);
    // Inflation rewards: the runtime credits the stake account.
    let mut acc = s.h.get(&stk).unwrap();
    acc.lamports += rewards;
    s.h.set(stk, acc);
    if let Some(c) = later_commission {
        ok(&s.h.run(&ix_set_fees(s.h.admin, (CREATE_FEE, c, WITHDRAW_BPS))));
    }
    // Reclaim impossible while the stake is active.
    fails(&s.h.run(&s.h.ix_reclaim(s.v, 0)));
    ok(&s.deactivate(0));
    fails(&s.h.run(&s.h.ix_reclaim(s.v, 0))); // still deactivating
    s.h.warp_epochs(2);
    let (v0, t0) = (s.h.lamports(&s.v), s.h.lamports(&treasury_pda()));
    // Anyone can trigger the reclaim: no signer.
    let r = s.h.run(&s.h.ix_reclaim(s.v, 0));
    ok(&r);
    eprintln!("CU reclaim_stake: {}", r.compute_units_consumed);
    let commission = s.h.lamports(&treasury_pda()) - t0;
    let back = s.h.lamports(&s.v) - v0;
    assert_eq!(back + commission, p + rewards, "lamport-exact conservation");
    assert_eq!(s.h.lamports(&stk), 0);
    assert_eq!(mask(&s.h, &s.v), 0);
    assert_eq!(principal(&s.h, &s.v, 0), 0);
    // The slot is reusable (if the commission stays under the signed max).
    if later_commission.is_none_or(|c| c <= COMMISSION_BPS) {
        ok(&s.stake(0, 2 * SOL));
    } else {
        fails_with(&s.stake(0, 2 * SOL), E::FeeAboveUserMax);
    }
    (commission, back)
}

#[test]
fn reclaim_takes_exact_commission_on_rewards_only() {
    let rewards = 123_456_789;
    let (commission, _) = full_cycle(rewards, None);
    assert_eq!(commission, rewards * COMMISSION_BPS as u64 / 10_000);
}

#[test]
fn no_rewards_no_commission() {
    let (commission, _) = full_cycle(0, None);
    assert_eq!(commission, 0);
}

#[test]
fn later_commission_increase_does_not_apply_but_decrease_does() {
    let rewards = 1_000_000_000;
    let (up, _) = full_cycle(rewards, Some(2_000));
    assert_eq!(up, rewards * COMMISSION_BPS as u64 / 10_000); // rate frozen
    let (down, _) = full_cycle(rewards, Some(500));
    assert_eq!(down, rewards * 500 / 10_000); // decrease applied
}

#[test]
fn deactivate_rules() {
    let mut s = S::new(10 * SOL);
    fails_with(&s.deactivate(0), E::StakeSlotEmpty);
    ok(&s.stake(0, 2 * SOL));
    // Without a valid PQ signature: rejected (otherwise yield griefing).
    let a = Action::deactivate(s.nonce, 0);
    let wrong = PqKey::new(9).sign(5, &a.digest(&s.v));
    fails_with(&s.h.exec_sig(s.owner, s.v, &a, &wrong), E::InvalidPqSignature);
    // A wallet other than the owner: rejected.
    let attacker = s.h.funded(SOL);
    fails_with(&s.h.exec(attacker, s.v, &s.key, 10, &a), E::NotVaultOwner);
    ok(&s.deactivate(0));
}

#[test]
fn reclaim_rejects_foreign_stake_account_and_empty_slot() {
    let mut a = S::new(10 * SOL);
    fails_with(&a.h.run(&a.h.ix_reclaim(a.v, 0)), E::StakeSlotEmpty);
    ok(&a.stake(0, 2 * SOL));
    // Stake account of another vault presented instead.
    let key2 = PqKey::new(2);
    let (_, v2) = a.h.vault(&key2, 0);
    let mut i = a.h.ix_reclaim(a.v, 0);
    i.accounts[1].pubkey = stake_pda(&v2, 0);
    fails_with(&a.h.run(&i), E::WrongAddress);
    // Fake treasury.
    let mut i = a.h.ix_reclaim(a.v, 0);
    i.accounts[3].pubkey = a.h.funded(SOL);
    fails(&a.h.run(&i));
}

#[test]
fn close_vault_refused_while_staked_and_closed_vault_cannot_stake() {
    let mut s = S::new(10 * SOL);
    ok(&s.stake(0, 2 * SOL));
    let dest = s.h.funded(SOL);
    fails_with(&s.act(Action::close(s.nonce, dest)), E::StakeActive);
    ok(&s.deactivate(0));
    s.h.warp_epochs(2);
    ok(&s.h.run(&s.h.ix_reclaim(s.v, 0)));
    ok(&s.act(Action::close(s.nonce, dest)));
    fails_with(&s.stake(1, 2 * SOL), E::VaultClosed);
}

#[test]
fn prefunded_stake_address_still_works() {
    let mut s = S::new(10 * SOL);
    let stk = s.h.next_stake_addr(&s.v);
    s.h.set(stk, system_account(777));
    ok(&s.stake(0, 2 * SOL));
    // Pre-funding counts as principal: never charged as a reward.
    assert_eq!(principal(&s.h, &s.v, 0), s.h.lamports(&stk));
}

// =============== Invariant 2, random sequences over several epochs ===============

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n.max(1)
    }
}

/// Invariant 2: vault + stake accounts + fees taken + outflows
/// = inflows (deposits, stake account rent paid by the owner, rewards).
/// Lamport-exact commission on every reclaim; a failed reclaim changes
/// nothing; an active stake is never reclaimed.
fn staking_seed(seed: u64, steps: usize) {
    let mut rng = Rng(seed);
    let mut s = S::new(60 * SOL);
    let dest = s.h.funded(SOL);
    let depositor = s.h.funded(10_000 * SOL);
    let rent_stake = s.h.rent(200);
    let rent_vault = s.h.rent(V::LEN);
    let stakes = |s: &S| (0..s.h.vault_u32(&s.v, V::NEXT_GEN)).map(|n| s.h.lamports(&stake_pda(&s.v, n))).sum::<u64>();
    // "Expected" balance of the vault + stakes system.
    let mut expected = s.h.lamports(&s.v);
    let mut fees = 0u64;
    let mut deactivated = [false; 8];
    let mut rewards_in = [0u64; 8];
    let mut principal_of = [0u64; 8];
    let (mut n_stake, mut n_reclaim, mut n_refused) = (0, 0, 0);

    for step in 0..steps {
        let ctx = format!("seed {seed}, step {step}");
        let m = mask(&s.h, &s.v);
        let t0 = s.h.lamports(&treasury_pda());
        match rng.below(8) {
            0 | 1 => {
                let free: Vec<u8> = (0..8).filter(|i| m & (1 << i) == 0).collect();
                let room = s.h.lamports(&s.v).saturating_sub(rent_vault);
                if free.is_empty() || room < 2 * SOL {
                    continue;
                }
                let i = free[rng.below(free.len() as u64) as usize];
                let amount = SOL + rng.below(room.min(8 * SOL) - SOL);
                ok(&s.stake(i, amount));
                expected += rent_stake; // paid by the owner wallet
                principal_of[i as usize] = amount + rent_stake;
                assert_eq!(principal(&s.h, &s.v, i as usize), principal_of[i as usize], "{ctx}");
                deactivated[i as usize] = false;
                rewards_in[i as usize] = 0;
                n_stake += 1;
            }
            2 => {
                // Inflation rewards credited by the runtime.
                let used: Vec<u8> = (0..8).filter(|i| m & (1 << i) != 0).collect();
                if used.is_empty() {
                    continue;
                }
                let i = used[rng.below(used.len() as u64) as usize];
                let r = rng.below(SOL / 10);
                let k = s.h.stake_addr(&s.v, i);
                let mut acc = s.h.get(&k).unwrap();
                acc.lamports += r;
                s.h.set(k, acc);
                expected += r;
                rewards_in[i as usize] += r;
            }
            3 => s.h.warp_epochs(1 + rng.below(2)),
            4 => {
                let used: Vec<u8> = (0..8).filter(|i| m & (1 << i) != 0 && !deactivated[*i as usize]).collect();
                if used.is_empty() {
                    continue;
                }
                let i = used[rng.below(used.len() as u64) as usize];
                ok(&s.deactivate(i));
                deactivated[i as usize] = true;
            }
            5 | 6 => {
                let i = rng.below(8) as u8;
                let (v0, k) = (s.h.lamports(&s.v), s.h.stake_addr(&s.v, i));
                let total = s.h.lamports(&k);
                let r = s.h.run(&s.h.ix_reclaim(s.v, i));
                if matches!(r.program_result, mollusk_svm::result::ProgramResult::Success) {
                    assert!(deactivated[i as usize], "{ctx}: active stake reclaimed!");
                    let fee = (total - principal_of[i as usize]) * COMMISSION_BPS as u64 / 10_000;
                    assert_eq!(total - principal_of[i as usize], rewards_in[i as usize], "{ctx}");
                    assert_eq!(s.h.lamports(&treasury_pda()) - t0, fee, "{ctx}: commission");
                    assert_eq!(s.h.lamports(&s.v) - v0, total - fee, "{ctx}");
                    expected -= fee;
                    fees += fee;
                    n_reclaim += 1;
                } else {
                    assert_eq!((s.h.lamports(&s.v), s.h.lamports(&k), s.h.lamports(&treasury_pda())), (v0, total, t0), "{ctx}");
                    n_refused += 1;
                }
            }
            _ => {
                if rng.below(2) == 0 {
                    let amt = 1 + rng.below(3 * SOL);
                    ok(&s.h.run(&ix_deposit(depositor, s.v, amt)));
                    expected += amt;
                } else {
                    let room = s.h.lamports(&s.v).saturating_sub(rent_vault);
                    if room == 0 || s.leaf > 240 {
                        continue;
                    }
                    let amt = 1 + rng.below(room.min(2 * SOL));
                    let d0 = s.h.lamports(&dest);
                    ok(&s.act(Action::withdraw(s.nonce, amt, dest)));
                    let fee = s.h.lamports(&treasury_pda()) - t0;
                    assert_eq!(s.h.lamports(&dest) - d0 + fee, amt, "{ctx}");
                    expected -= amt;
                    fees += fee;
                }
            }
        }
        assert_eq!(s.h.lamports(&s.v) + stakes(&s), expected, "{ctx}: invariant 2");
        assert!(s.h.lamports(&s.v) >= rent_vault, "{ctx}: rent");
        if s.leaf > 240 {
            break; // end of the XMSS tree for this sequence
        }
    }
    eprintln!("seed {seed}: {n_stake} stakes, {n_reclaim} reclaims, {n_refused} rejected, {fees} lamports in fees");
    assert!(n_stake > 0 && n_reclaim > 0 && n_refused > 0);
}

#[test]
fn invariant_2_holds_over_random_staking_sequences() {
    for seed in [7, 0xC0FF_EE00_1234_5678, 0x1357_9BDF_2468_ACE0] {
        staking_seed(seed, 600);
    }
}

/// Found in a security review: reclaiming then sending rent back to the stake
/// account's address, in the same tx, leaves that address occupied by a stake
/// program account. Before per-generation stake addresses, the slot was blocked forever.
#[test]
fn squatted_stake_address_does_not_block_the_slot() {
    let mut s = S::new(10 * SOL);
    ok(&s.stake(0, 2 * SOL));
    ok(&s.deactivate(0));
    s.h.warp_epochs(2);
    let attacker = s.h.funded(SOL);
    let old = s.h.stake_addr(&s.v, 0);
    let rent = s.h.rent(200);
    for r in s.h.run_tx(&[
        s.h.ix_reclaim(s.v, 0),
        solana_instruction::Instruction::new_with_bytes(
            Pubkey::default(),
            &[&2u32.to_le_bytes()[..], &rent.to_le_bytes()].concat(),
            vec![solana_instruction::AccountMeta::new(attacker, true), solana_instruction::AccountMeta::new(old, false)],
        ),
    ]) {
        ok(&r);
    }
    assert_eq!(s.h.get(&old).unwrap().owner, STAKE, "address squatted");
    // The slot remains usable: the new stake gets a fresh address.
    ok(&s.stake(0, 2 * SOL));
    assert_ne!(s.h.stake_addr(&s.v, 0), old);
    assert_eq!(s.h.vault_u32(&s.v, V::NEXT_GEN), 2);
    // The squatted account never enters the vault's accounts.
    let mut i = s.h.ix_reclaim(s.v, 0);
    i.accounts[1].pubkey = old;
    fails_with(&s.h.run(&i), E::WrongAddress);
}

#[test]
fn deactivate_rejects_another_slot_account() {
    let mut s = S::new(10 * SOL);
    ok(&s.stake(0, 2 * SOL));
    ok(&s.stake(1, 2 * SOL));
    let a = Action::deactivate(s.nonce, 0);
    let sig = s.key.sign(s.leaf, &a.digest(&s.v));
    ok(&s.h.run(&ix_write(s.owner, s.v, a.nonce, &sig[..CHUNK])));
    let mut i = a.exec_ix(s.owner, s.v, buffer_pda(&s.v, a.nonce, &sig[..CHUNK]), &sig[CHUNK..]);
    i.accounts[3].pubkey = s.h.stake_addr(&s.v, 1);
    fails_with(&s.h.run(&i), E::WrongAddress);
    i.accounts[3].pubkey = s.h.stake_addr(&s.v, 0);
    ok(&s.h.run(&i));
}

/// Fixture for the TypeScript SDK tests (LiteSVM): a valid vote account.
#[test]
fn write_vote_account_fixture() {
    let a = vote_account();
    std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/vote_account.bin"), &a.data).unwrap();
}

/// Staked principal counts toward the cap, otherwise "stake then redeposit" would bypass it.
#[test]
fn deposit_cap_counts_staked_principal() {
    let mut s = S::new(10 * SOL);
    ok(&s.stake(0, 5 * SOL));
    let principal = s.h.vault_u64(&s.v, quantum_vault::state::vault::PRINCIPALS);
    assert!(principal >= 5 * SOL);
    // Cap = what is already there (free + staked): nothing more gets in.
    let free = s.h.lamports(&s.v) - s.h.rent(quantum_vault::state::vault::LEN);
    ok(&s.h.run(&ix_set_deposit_cap(s.h.admin, free + principal)));
    fails_with(&s.h.run(&ix_deposit(s.owner, s.v, 1)), quantum_vault::error::VaultError::DepositAboveCap);
    // One SOL of headroom: one SOL goes in, not one lamport more.
    ok(&s.h.run(&ix_set_deposit_cap(s.h.admin, free + principal + SOL)));
    ok(&s.h.run(&ix_deposit(s.owner, s.v, SOL)));
    fails_with(&s.h.run(&ix_deposit(s.owner, s.v, 1)), quantum_vault::error::VaultError::DepositAboveCap);
}
