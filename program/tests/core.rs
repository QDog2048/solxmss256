//! Phase 1: happy paths + one attack test per check.
mod common;
use common::*;
use quantum_vault::{error::VaultError as E, message, state};
use solana_pubkey::Pubkey;

// =============== Signed message format ===============

/// Vector computed WITHOUT the program's code: pins the digest format.
/// If this test breaks, every existing signature becomes invalid.
#[test]
fn digest_format_is_frozen() {
    use sha3::{Digest, Keccak256};
    let (pid, vault) = ([1u8; 32], [2u8; 32]);
    let params = [3u8; 40];
    let mut h = Keccak256::new();
    h.update(b"QVAULT-v1");
    h.update(pid);
    h.update(b"QVAULT-localnet-not-a-real-chain");
    h.update(vault);
    h.update([7u8]);
    h.update(5u64.to_le_bytes());
    h.update(99u64.to_le_bytes());
    h.update(20u16.to_le_bytes());
    h.update(params);
    let expected: [u8; 32] = h.finalize().into();
    assert_eq!(message::digest(&pid, &vault, 7, 5, 99, 20, &params), expected);
}

// =============== Config and admin ===============

#[test]
fn init_config_only_once_and_only_by_upgrade_authority() {
    let h = H::bare();
    let payer = h.funded(10 * SOL);
    let intruder = h.funded(SOL);
    let fees = (CREATE_FEE, COMMISSION_BPS, WITHDRAW_BPS);
    // Front-running: a third party tries to make itself admin.
    fails_with(&h.run(&ix_init_config(payer, intruder, intruder, intruder, fees)), E::NotUpgradeAuthority);
    // Authority not a signer.
    let mut i = ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, fees);
    i.accounts[1].is_signer = false;
    fails_with(&h.run(&i), E::MissingSignature);
    // Fees above the hard-coded caps.
    let too_high = (MAX_CREATE_FEE + 1, COMMISSION_BPS, WITHDRAW_BPS);
    fails_with(&h.run(&ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, too_high)), E::FeeAboveCap);
    ok(&h.run(&ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, fees)));
    fails_with(&h.run(&ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, fees)), E::AlreadyInitialized);
}
const MAX_CREATE_FEE: u64 = quantum_vault::consts::MAX_CREATE_FEE_LAMPORTS;

#[test]
fn init_config_survives_prefunded_pdas() {
    let h = H::bare();
    // An attacker pre-funds the addresses to block CreateAccount.
    h.set(config_pda(), system_account(1));
    h.set(treasury_pda(), system_account(5_000));
    let payer = h.funded(10 * SOL);
    ok(&h.run(&ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, (CREATE_FEE, 0, 0))));
    assert_eq!(h.get(&config_pda()).unwrap().owner, PROGRAM);
}

#[test]
fn set_fees_is_admin_only_and_capped() {
    let h = H::new();
    let intruder = h.funded(SOL);
    fails_with(&h.run(&ix_set_fees(intruder, (0, 0, 0))), E::NotAdmin);
    let mut i = ix_set_fees(h.admin, (0, 0, 0));
    i.accounts[0].is_signer = false;
    fails_with(&h.run(&i), E::MissingSignature);
    fails_with(&h.run(&ix_set_fees(h.admin, (0, 2_001, 0))), E::FeeAboveCap);
    fails_with(&h.run(&ix_set_fees(h.admin, (0, 0, 101))), E::FeeAboveCap);
    ok(&h.run(&ix_set_fees(h.admin, (MAX_CREATE_FEE, 2_000, 100))));
}

#[test]
fn treasury_goes_only_to_fixed_destination_and_keeps_rent() {
    let h = H::new();
    let key = PqKey::new(1);
    h.vault(&key, 0); // 0.1 SOL creation fee in the treasury
    let t = treasury_pda();
    let available = h.lamports(&t) - h.rent(state::treasury::LEN);
    assert_eq!(available, CREATE_FEE);
    let intruder = h.funded(SOL);
    fails_with(&h.run(&ix_withdraw_treasury(h.admin, intruder, 1)), E::WrongDestination);
    fails_with(&h.run(&ix_withdraw_treasury(intruder, h.treasury_dest, 1)), E::NotAdmin);
    fails_with(&h.run(&ix_withdraw_treasury(h.admin, h.treasury_dest, available + 1)), E::BelowRentExemption);
    let before = h.lamports(&h.treasury_dest);
    ok(&h.run(&ix_withdraw_treasury(h.admin, h.treasury_dest, available)));
    assert_eq!(h.lamports(&h.treasury_dest), before + available);
}

// =============== Creation and deposit ===============

#[test]
fn create_vault_takes_fee_and_respects_user_max() {
    let h = H::new();
    let key = PqKey::new(1);
    let owner = h.funded(10 * SOL);
    fails_with(&h.create(owner, 0, &key, 0, CREATE_FEE - 1), E::FeeAboveUserMax);
    let (t0, o0) = (h.lamports(&treasury_pda()), h.lamports(&owner));
    let (w1, c1) = h.create_ixs(owner, 0, &key, 0, CREATE_FEE);
    ok(&h.run(&w1)); // idempotent: already written by the failed attempt
    let r = h.run(&c1);
    ok(&r);
    eprintln!("CU create_vault (XMSS proof included): {}", r.compute_units_consumed);
    let v = vault_pda(&owner, 0);
    let rent = h.rent(state::vault::LEN);
    assert_eq!(h.lamports(&treasury_pda()), t0 + CREATE_FEE);
    // The proof buffer (written before o0) is closed: its rent goes back to the owner.
    let buf_rent = h.rent(state::pqsig::LEN);
    assert_eq!(h.lamports(&owner), o0 - CREATE_FEE - rent + buf_rent);
    let data = h.get(&v).unwrap().data;
    assert_eq!(&data[state::vault::OWNER..state::vault::OWNER + 32], owner.as_ref());
    assert_eq!(&data[state::vault::PQ_KEY..state::vault::PQ_KEY + 41], &key.pk);
    fails_with(&h.create(owner, 0, &key, 1, CREATE_FEE), E::AlreadyInitialized);
}

/// A key that cannot sign cannot be registered.
#[test]
fn create_vault_requires_proof_of_possession() {
    let h = H::new();
    let key = PqKey::new(1);
    let other = PqKey::new(2);
    let owner = h.funded(10 * SOL);
    let v = vault_pda(&owner, 0);
    // Key A declared, proof signed by key B (= a key the owner cannot use).
    let sig = other.sign(0, &create_digest(&v, &key.pk, FAR));
    ok(&h.run(&ix_write_new(owner, 0, &sig[..CHUNK])));
    fails_with(&h.run(&ix_create_vault(owner, 0, &key.pk, CREATE_FEE, FAR, &sig[..CHUNK], &sig[CHUNK..])), E::InvalidPqSignature);
    // Proof for another message (another vault): rejected.
    let sig = key.sign(0, &create_digest(&vault_pda(&owner, 1), &key.pk, FAR));
    ok(&h.run(&ix_write_new(owner, 0, &sig[..CHUNK])));
    fails_with(&h.run(&ix_create_vault(owner, 0, &key.pk, CREATE_FEE, FAR, &sig[..CHUNK], &sig[CHUNK..])), E::InvalidPqSignature);
    // Proof on a leaf from the rotation reserve: rejected.
    fails_with(&h.create(owner, 0, &key, 250, CREATE_FEE), E::RotationRequired);
    // Expired proof.
    let mut h = h;
    h.warp(FAR + 1);
    fails_with(&h.create(owner, 0, &key, 3, CREATE_FEE), E::Expired);
}

#[test]
fn creation_buffer_rules() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, _) = h.vault(&key, 0);
    // Creation buffer for an already created vault: rejected.
    fails_with(&h.run(&ix_write_new(owner, 0, &[1; 10])), E::AlreadyInitialized);
    // Vault address that is not the one for (owner, vault_id).
    let mut i = ix_write_new(owner, 5, &[1; 10]);
    i.accounts[1].pubkey = vault_pda(&owner, 6);
    fails_with(&h.run(&i), E::WrongAddress);
}

#[test]
fn create_vault_rejects_wrong_address_and_survives_prefunding() {
    let h = H::new();
    let key = PqKey::new(1);
    let owner = h.funded(10 * SOL);
    // Vault address that does not match the seeds.
    let (w1, mut c1) = h.create_ixs(owner, 0, &key, 0, CREATE_FEE);
    ok(&h.run(&w1));
    c1.accounts[1].pubkey = vault_pda(&owner, 1);
    fails_with(&h.run(&c1), E::WrongAddress);
    // Griefing by pre-funding the address.
    h.set(vault_pda(&owner, 0), system_account(1_000));
    ok(&h.create(owner, 0, &key, 0, CREATE_FEE));
}

#[test]
fn create_vault_rejects_fake_config() {
    let h = H::new();
    let key = PqKey::new(1);
    let owner = h.funded(10 * SOL);
    // Exact copy of the config, but owned by another program.
    let mut fake = h.get(&config_pda()).unwrap();
    fake.owner = Pubkey::new_unique();
    let fake_key = Pubkey::new_unique();
    h.set(fake_key, fake);
    let (w1, mut c1) = h.create_ixs(owner, 0, &key, 0, CREATE_FEE);
    ok(&h.run(&w1));
    c1.accounts[3].pubkey = fake_key;
    fails_with(&h.run(&c1), E::WrongOwnerProgram);
}

#[test]
fn anyone_can_deposit_into_open_vault() {
    let h = H::new();
    let key = PqKey::new(1);
    let (_, v) = h.vault(&key, 0);
    let stranger = h.funded(5 * SOL);
    let before = h.lamports(&v);
    ok(&h.run(&ix_deposit(stranger, v, 2 * SOL)));
    assert_eq!(h.lamports(&v), before + 2 * SOL);
    fails_with(&h.run(&ix_deposit(stranger, v, 0)), E::ZeroAmount);
}

// =============== Deposit cap ===============

#[test]
fn deposit_cap_is_enforced_per_vault_up_to_the_exact_limit() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 4 * SOL);
    ok(&h.run(&ix_set_deposit_cap(h.admin, 10 * SOL)));
    // Exactly at the cap: accepted (the vault's rent is not counted).
    ok(&h.run(&ix_deposit(owner, v, 6 * SOL)));
    // One more lamport: rejected, and nothing moves.
    let before = h.lamports(&v);
    fails_with(&h.run(&ix_deposit(owner, v, 1)), E::DepositAboveCap);
    // A third party cannot bypass the cap either.
    let stranger = h.funded(5 * SOL);
    fails_with(&h.run(&ix_deposit(stranger, v, SOL)), E::DepositAboveCap);
    assert_eq!(h.lamports(&v), before);
    // Another vault has its own cap.
    let key2 = PqKey::new(2);
    let (owner2, v2) = h.vault(&key2, 0);
    ok(&h.run(&ix_deposit(owner2, v2, 10 * SOL)));
}

#[test]
fn deposit_cap_zero_blocks_every_deposit_and_raising_it_moves_no_funds() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 3 * SOL);
    // Safe by default: cap 0 = no deposits.
    ok(&h.run(&ix_set_deposit_cap(h.admin, 0)));
    fails_with(&h.run(&ix_deposit(owner, v, 1)), E::DepositAboveCap);
    // Lowering the cap below the balance does not touch funds already there.
    assert!(h.lamports(&v) > 3 * SOL);
    let (vb, tb) = (h.lamports(&v), h.lamports(&treasury_pda()));
    ok(&h.run(&ix_set_deposit_cap(h.admin, u64::MAX)));
    assert_eq!((h.lamports(&v), h.lamports(&treasury_pda())), (vb, tb));
    ok(&h.run(&ix_deposit(owner, v, 500 * SOL))); // beyond any beta cap
}

#[test]
fn set_deposit_cap_is_admin_only_and_signed() {
    let h = H::new();
    let intruder = h.funded(SOL);
    fails_with(&h.run(&ix_set_deposit_cap(intruder, u64::MAX)), E::NotAdmin);
    let mut i = ix_set_deposit_cap(h.admin, u64::MAX);
    i.accounts[0].is_signer = false;
    fails_with(&h.run(&i), E::MissingSignature);
    // Malformed data: rejected.
    let mut i = ix_set_deposit_cap(h.admin, 1);
    i.data.push(0);
    fails_with(&h.run(&i), E::InvalidInstruction);
}

#[test]
fn deposit_rejects_a_forged_config_with_a_higher_cap() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, SOL);
    ok(&h.run(&ix_set_deposit_cap(h.admin, 2 * SOL)));
    // Fake config: same bytes, unlimited cap, but not our account.
    let mut fake = h.get(&config_pda()).unwrap();
    fake.data[quantum_vault::state::config::DEPOSIT_CAP..quantum_vault::state::config::DEPOSIT_CAP + 8].copy_from_slice(&u64::MAX.to_le_bytes());
    let forged_owned_by_other = Pubkey::new_unique();
    let mut other = fake.clone();
    other.owner = Pubkey::new_unique();
    h.set(forged_owned_by_other, other);
    let mut i = ix_deposit(owner, v, 5 * SOL);
    i.accounts[2].pubkey = forged_owned_by_other;
    fails_with(&h.run(&i), E::WrongOwnerProgram);
    // Same bytes, right owner, wrong address (not the config PDA).
    let forged_ours = Pubkey::new_unique();
    h.set(forged_ours, fake);
    let mut i = ix_deposit(owner, v, 5 * SOL);
    i.accounts[2].pubkey = forged_ours;
    fails(&h.run(&i));
    // A vault in place of the config: rejected (wrong account type).
    let mut i = ix_deposit(owner, v, 5 * SOL);
    i.accounts[2].pubkey = v;
    fails(&h.run(&i));
}

// =============== Withdrawal: happy path ===============

#[test]
fn withdraw_happy_path_exact_accounting() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let (v0, d0, t0, o0) = (h.lamports(&v), h.lamports(&dest), h.lamports(&treasury_pda()), h.lamports(&owner));

    let a = Action::withdraw(0, 4 * SOL, dest);
    let r = h.exec(owner, v, &key, 1, &a);
    ok(&r);
    eprintln!("CU withdraw (tx 2, XMSS verification included): {}", r.compute_units_consumed);

    let fee = 4 * SOL * WITHDRAW_BPS as u64 / 10_000; // 0.008 SOL
    assert_eq!(h.lamports(&v), v0 - 4 * SOL);
    assert_eq!(h.lamports(&dest), d0 + 4 * SOL - fee);
    assert_eq!(h.lamports(&treasury_pda()), t0 + fee);
    // The buffer's rent went back to the owner: zero net cost for them.
    assert_eq!(h.lamports(&owner), o0);
    assert_eq!(h.vault_u64(&v, state::vault::NONCE), 1);
    assert_eq!(h.vault_u32(&v, state::vault::NEXT_LEAF), 2); // leaf 0 = creation proof
}

#[test]
fn withdraw_to_own_wallet_is_allowed() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    ok(&h.exec(owner, v, &key, 1, &Action::withdraw(0, SOL, owner)));
}

// =============== Withdrawal: attacks ===============

#[test]
fn replayed_signature_is_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    ok(&h.exec_sig(owner, v, &a, &sig));
    // Same action, same signature: the nonce has advanced.
    fails_with(&h.exec_sig(owner, v, &a, &sig), E::BadNonce);
    // Same signature, rewritten for nonce 1: the digest differs.
    let mut a1 = a.clone();
    a1.nonce = 1;
    fails_with(&h.exec_sig(owner, v, &a1, &sig), E::InvalidPqSignature);
}

#[test]
fn tampered_amount_or_destination_breaks_signature() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let attacker = h.funded(SOL);
    let signed = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &signed.digest(&v));
    // Amount modified.
    fails_with(&h.exec_sig(owner, v, &Action::withdraw(0, 9 * SOL, dest), &sig), E::InvalidPqSignature);
    // Destination modified (parameter AND account).
    fails_with(&h.exec_sig(owner, v, &Action::withdraw(0, SOL, attacker), &sig), E::InvalidPqSignature);
    // Signed max fee modified.
    let mut more_fee = signed.clone();
    more_fee.max_fee_bps = 100;
    fails_with(&h.exec_sig(owner, v, &more_fee, &sig), E::InvalidPqSignature);
    // Expiry pushed back.
    let mut later = signed.clone();
    later.expiry += 1;
    fails_with(&h.exec_sig(owner, v, &later, &sig), E::InvalidPqSignature);
    // Destination in the parameters ≠ account passed.
    let i = signed.exec_ix(owner, v, buffer_pda(&v, 0, &sig[..CHUNK]), &sig[CHUNK..]);
    let mut i2 = i.clone();
    i2.accounts[3].pubkey = attacker;
    fails_with(&h.run(&i2), E::WrongDestination);
    // The intact signature still passes.
    ok(&h.exec_sig(owner, v, &signed, &sig));
}

#[test]
fn signature_for_one_action_cannot_be_used_for_another() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let close = Action::close(0, dest);
    let sig = key.sign(1, &close.digest(&v));
    // Same destination, but a "withdraw" action: different action tag.
    let withdraw = Action::withdraw(0, SOL, dest);
    fails_with(&h.exec_sig(owner, v, &withdraw, &sig), E::InvalidPqSignature);
}

#[test]
fn signature_is_bound_to_its_vault() {
    let h = H::new();
    let key = PqKey::new(1);
    // Two vaults with THE SAME PQ key (a case the client prevents).
    let (o1, v1) = h.vault(&key, 10 * SOL);
    let (o2, v2) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig_for_v1 = key.sign(1, &a.digest(&v1));
    fails_with(&h.exec_sig(o2, v2, &a, &sig_for_v1), E::InvalidPqSignature);
    ok(&h.exec_sig(o1, v1, &a, &sig_for_v1));
}

#[test]
fn ed25519_owner_is_required() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let attacker = h.funded(SOL);
    let a = Action::withdraw(0, SOL, attacker);
    let sig = key.sign(1, &a.digest(&v)); // PQ key stolen, but not the wallet
    // The attacker signs with their own wallet.
    fails_with(&h.run(&ix_write(attacker, v, 0, &sig[..CHUNK])), E::NotVaultOwner);
    ok(&h.run(&ix_write(owner, v, 0, &sig[..CHUNK])));
    let mut i = a.exec_ix(attacker, v, buffer_pda(&v, 0, &sig[..CHUNK]), &sig[CHUNK..]);
    fails_with(&h.run(&i), E::NotVaultOwner);
    // The owner is passed but does not sign the transaction.
    i.accounts[0].pubkey = owner;
    i.accounts[0].is_signer = false;
    fails_with(&h.run(&i), E::MissingSignature);
}

#[test]
fn expired_message_is_rejected() {
    let mut h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let mut a = Action::withdraw(0, SOL, dest);
    a.expiry = 100;
    let sig = key.sign(1, &a.digest(&v));
    h.warp(101);
    fails_with(&h.exec_sig(owner, v, &a, &sig), E::Expired);
    // Re-sign with the next leaf and a new expiry.
    a.expiry = 10_000;
    ok(&h.exec(owner, v, &key, 2, &a));
}

#[test]
fn leaves_strictly_increase() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    ok(&h.exec(owner, v, &key, 6, &Action::withdraw(0, SOL, dest))); // skipping leaves is allowed
    assert_eq!(h.vault_u32(&v, state::vault::NEXT_LEAF), 7);
    fails_with(&h.exec(owner, v, &key, 6, &Action::withdraw(1, SOL, dest)), E::LeafAlreadyUsed);
    fails_with(&h.exec(owner, v, &key, 1, &Action::withdraw(1, SOL, dest)), E::LeafAlreadyUsed);
    ok(&h.exec(owner, v, &key, 7, &Action::withdraw(1, SOL, dest)));
}

#[test]
fn fee_above_user_max_is_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    // The admin raises the fees (under the cap) after signing.
    ok(&h.run(&ix_set_fees(h.admin, (CREATE_FEE, COMMISSION_BPS, 50))));
    fails_with(&h.exec(owner, v, &key, 1, &Action::withdraw(0, SOL, dest)), E::FeeAboveUserMax);
}

#[test]
fn vault_never_goes_below_rent() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let all = h.lamports(&v);
    fails_with(&h.exec(owner, v, &key, 1, &Action::withdraw(0, all, dest)), E::BelowRentExemption);
    let max = all - h.rent(state::vault::LEN);
    ok(&h.exec(owner, v, &key, 2, &Action::withdraw(0, max, dest)));
}

#[test]
fn duplicate_accounts_are_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    for dest in [v, treasury_pda(), config_pda()] {
        let a = Action::withdraw(0, SOL, dest);
        let sig = key.sign(1, &a.digest(&v));
        ok(&h.run(&ix_write(owner, v, 0, &sig[..CHUNK])));
        let r = h.run(&a.exec_ix(owner, v, buffer_pda(&v, 0, &sig[..CHUNK]), &sig[CHUNK..]));
        fails_with(&r, E::DuplicateAccount);
    }
    // The buffer itself as destination.
    let sig = key.sign(1, &Action::withdraw(0, SOL, owner).digest(&v));
    ok(&h.run(&ix_write(owner, v, 0, &sig[..CHUNK])));
    let b = buffer_pda(&v, 0, &sig[..CHUNK]);
    fails_with(&h.run(&Action::withdraw(0, SOL, b).exec_ix(owner, v, b, &sig[CHUNK..])), E::DuplicateAccount);
}

#[test]
fn foreign_buffer_is_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let other_key = PqKey::new(2);
    let (o2, v2) = h.vault(&other_key, 10 * SOL);
    // Valid buffer of vault 2 presented for vault 1.
    let a = Action::withdraw(0, SOL, o2);
    let sig = other_key.sign(1, &a.digest(&v2));
    ok(&h.run(&ix_write(o2, v2, 0, &sig)));
    let i = Action::withdraw(0, SOL, o2).exec_ix(owner, v, buffer_pda(&v2, 0, &sig), &[]);
    fails_with(&h.run(&i), E::WrongAccountType);
}

// =============== Signature buffer ===============

#[test]
fn buffer_write_rules() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    // Future nonce: a signature cannot be prepared in advance.
    fails_with(&h.run(&ix_write(owner, v, 1, &[1; 10])), E::BadNonce);
    // Head empty or longer than a signature.
    fails_with(&h.run(&ix_write(owner, v, 0, &[])), E::BufferOutOfRange);
    fails_with(&h.run(&ix_write(owner, v, 0, &[1; 1038])), E::BufferOutOfRange);
    // Address that does not match the content.
    let mut i = ix_write(owner, v, 0, &[1; 10]);
    i.accounts[2].pubkey = buffer_pda(&v, 0, &[2; 10]);
    fails_with(&h.run(&i), E::WrongAddress);
    // Write, then identical resend: no effect (idempotent).
    let buf = buffer_pda(&v, 0, &[1; 10]);
    ok(&h.run(&ix_write(owner, v, 0, &[1; 10])));
    let before = h.get(&buf).unwrap();
    ok(&h.run(&ix_write(owner, v, 0, &[1; 10])));
    assert_eq!(h.get(&buf).unwrap(), before);
    // A buffer for the current nonce cannot be closed (otherwise withdrawals could be frozen).
    fails_with(&h.run(&ix_close_buffer(owner, v, buf)), E::BufferInUse);
    let stranger = h.funded(SOL);
    fails_with(&h.run(&ix_close_buffer(stranger, v, buf)), E::NotVaultOwner);
    // Once the nonce is consumed by another action, the buffer is stale: the owner reclaims the rent.
    ok(&h.exec(owner, v, &key, 1, &Action::withdraw(0, SOL, dest)));
    let (o0, rent) = (h.lamports(&owner), h.lamports(&buf));
    ok(&h.run(&ix_close_buffer(owner, v, buf)));
    assert_eq!(h.lamports(&owner), o0 + rent);
}

/// Found in a security review: an attacker holding the owner's Ed25519 key can
/// neither modify nor delete the buffer of a pending action.
#[test]
fn pending_buffer_cannot_be_tampered_with_owner_ed25519_key() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    let (head, tail) = sig.split_at(CHUNK);
    ok(&h.run(&ix_write(owner, v, 0, head)));
    let buf = buffer_pda(&v, 0, head);
    // The attacker signs with the owner's key: overwrite at the same address...
    let mut garbage = head.to_vec();
    garbage[0] ^= 1;
    let mut i = ix_write(owner, v, 0, &garbage);
    i.accounts[2].pubkey = buf;
    fails_with(&h.run(&i), E::WrongAddress);
    // ...or close the buffer.
    fails_with(&h.run(&ix_close_buffer(owner, v, buf)), E::BufferInUse);
    // Their own buffers elsewhere do not interfere.
    ok(&h.run(&ix_write(owner, v, 0, &garbage)));
    ok(&h.run(&a.exec_ix(owner, v, buf, tail)));
}

/// A buffer pre-funded by a third party at the expected address remains usable.
#[test]
fn prefunded_buffer_still_works() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    h.set(buffer_pda(&v, 0, &sig[..CHUNK]), system_account(7));
    ok(&h.exec_sig(owner, v, &a, &sig));
}

#[test]
fn partially_written_buffer_never_verifies() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    let (head, tail) = sig.split_at(CHUNK);
    ok(&h.run(&ix_write(owner, v, 0, head)));
    let buf = buffer_pda(&v, 0, head);
    // Tail missing, truncated or too long.
    fails_with(&h.run(&a.exec_ix(owner, v, buf, &[])), E::InvalidPqSignature);
    fails_with(&h.run(&a.exec_ix(owner, v, buf, &tail[1..])), E::InvalidPqSignature);
    fails_with(&h.run(&a.exec_ix(owner, v, buf, &[tail, &[0]].concat())), E::InvalidPqSignature);
    ok(&h.run(&a.exec_ix(owner, v, buf, tail)));
}

// =============== Rotation ===============

#[test]
fn rotation_reserve_and_key_rotation() {
    let h = H::new();
    let k1 = PqKey::new(1);
    let k2 = PqKey::new(2);
    let (owner, v) = h.vault(&k1, 10 * SOL);
    let dest = h.funded(SOL);
    // The last 8 leaves are reserved for rotation.
    fails_with(&h.exec(owner, v, &k1, 248, &Action::withdraw(0, SOL, dest)), E::RotationRequired);
    ok(&h.exec(owner, v, &k1, 247, &Action::withdraw(0, SOL, dest)));
    fails_with(&h.exec(owner, v, &k1, 249, &Action::withdraw(1, SOL, dest)), E::RotationRequired);
    // Rotation to the same key: rejected.
    fails_with(&h.rotate(owner, v, 1, &k1, 250, &k1, 251), E::SameKey);
    // The new key must prove it can sign (here, a signature from a 3rd key).
    let k3 = PqKey::new(3);
    let a = Action::rotate(1, &k2.pk);
    let d = a.digest(&v);
    let (os, wrong) = (k1.sign(250, &d), k3.sign(0, &d));
    ok(&h.run(&ix_write(owner, v, 1, &os[..CHUNK])));
    ok(&h.run(&ix_write(owner, v, 1, &wrong[..CHUNK])));
    fails_with(&h.run(&ix_rotate(owner, v, &a, &os, &wrong)), E::InvalidPqSignature);
    // New key's proof on a reserve leaf: rejected.
    fails_with(&h.rotate(owner, v, 1, &k1, 250, &k2, 249), E::RotationRequired);
    let r = h.rotate(owner, v, 1, &k1, 250, &k2, 0);
    ok(&r);
    eprintln!("CU rotate_key (two XMSS verifications): {}", r.compute_units_consumed);
    assert_eq!(h.vault_u32(&v, state::vault::NEXT_LEAF), 1); // leaf 0 = proof
    assert_eq!(h.vault_u32(&v, state::vault::KEY_INDEX), 1);
    // The old key is worthless now; the new one continues after its proof.
    fails_with(&h.exec(owner, v, &k1, 251, &Action::withdraw(2, SOL, dest)), E::InvalidPqSignature);
    fails_with(&h.exec(owner, v, &k2, 0, &Action::withdraw(2, SOL, dest)), E::LeafAlreadyUsed);
    ok(&h.exec(owner, v, &k2, 1, &Action::withdraw(2, SOL, dest)));
}

// =============== Closing (tombstone) ===============

#[test]
fn close_vault_is_a_tombstone() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let rent = h.rent(state::vault::LEN);
    let amount = h.lamports(&v) - rent;
    let (d0, t0) = (h.lamports(&dest), h.lamports(&treasury_pda()));
    ok(&h.exec(owner, v, &key, 1, &Action::close(0, dest)));
    let fee = amount * WITHDRAW_BPS as u64 / 10_000;
    assert_eq!(h.lamports(&v), rent);
    assert_eq!(h.lamports(&dest), d0 + amount - fee);
    assert_eq!(h.lamports(&treasury_pda()), t0 + fee);
    assert_eq!(h.get(&v).unwrap().data[state::vault::STATUS], state::vault::STATUS_CLOSED);
    // A vault cannot be recreated at the same address (nonce reset to 0 = replay).
    fails_with(&h.create(owner, 0, &key, 3, CREATE_FEE), E::AlreadyInitialized);
    // No more deposits through the program...
    fails_with(&h.run(&ix_deposit(owner, v, SOL)), E::VaultClosed);
    // ...but SOL sent by mistake remains recoverable with the dual signature.
    let mut acc = h.get(&v).unwrap();
    acc.lamports += SOL;
    h.set(v, acc);
    ok(&h.exec(owner, v, &key, 2, &Action::withdraw(1, SOL, dest)));
}

// =============== Defense in depth (isolated by mutation testing) ===============

/// An old signature whose leaf is still free (artificial case: the client
/// always signs in leaf order): the nonce alone blocks it.
#[test]
fn stale_nonce_is_rejected_even_with_fresh_leaf() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let stale = Action::withdraw(0, SOL, dest);
    let stale_sig = key.sign(11, &stale.digest(&v)); // signed, never executed
    ok(&h.exec(owner, v, &key, 4, &Action::withdraw(0, SOL, dest))); // nonce → 1, next_leaf → 5
    // Rewritten into the current nonce's buffer, presented with its original nonce.
    ok(&h.run(&ix_write(owner, v, 1, &stale_sig)));
    let i = stale.exec_ix(owner, v, buffer_pda(&v, 1, &stale_sig), &[]);
    fails_with(&h.run(&i), E::BadNonce);
}

/// A buffer left over from an old nonce (impossible through the program, injected
/// here) must not be usable for the current nonce.
#[test]
fn buffer_from_old_nonce_is_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(1, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    ok(&h.run(&ix_write(owner, v, 0, &sig))); // buffer for nonce 0
    let mut acc = h.get(&v).unwrap();
    acc.data[state::vault::NONCE..state::vault::NONCE + 8].copy_from_slice(&1u64.to_le_bytes());
    h.set(v, acc);
    fails_with(&h.run(&a.exec_ix(owner, v, buffer_pda(&v, 0, &sig), &[])), E::BadNonce);
}

/// Vault address already taken by an account of another program.
#[test]
fn create_vault_on_foreign_account_fails() {
    let h = H::new();
    let key = PqKey::new(1);
    let owner = h.funded(10 * SOL);
    let mut foreign = system_account(SOL);
    foreign.owner = Pubkey::new_unique();
    h.set(vault_pda(&owner, 0), foreign);
    fails(&h.create(owner, 0, &key, 0, CREATE_FEE));
}

// =============== Tests requested by a security review ===============

/// The leaf index is authenticated: modifying it breaks the signature.
#[test]
fn leaf_index_bytes_are_authenticated() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(4, &a.digest(&v));
    for forged_leaf in [5u32, 4 + 256, 300, u32::MAX] {
        let mut s2 = sig.clone();
        s2[..4].copy_from_slice(&forged_leaf.to_be_bytes());
        fails_with(&h.exec_sig(owner, v, &a, &s2), E::InvalidPqSignature);
    }
    ok(&h.exec_sig(owner, v, &a, &sig));
}

#[test]
fn init_config_rejects_bad_program_data() {
    let payer_fees = (CREATE_FEE, COMMISSION_BPS, WITHDRAW_BPS);
    type Case = (&'static str, fn(&mut solana_account::Account), E);
    let cases: [Case; 3] = [
        ("authority None (frozen program)", |a| a.data[12] = 0, E::NotUpgradeAuthority),
        ("wrong tag", |a| a.data[0] = 2, E::NotUpgradeAuthority),
        ("not owned by the loader", |a| a.owner = Pubkey::new_unique(), E::WrongOwnerProgram),
    ];
    for (name, mutate, err) in cases {
        let h = H::bare();
        let mut pd = h.get(&program_data_pda()).unwrap();
        mutate(&mut pd);
        h.set(program_data_pda(), pd);
        let payer = h.funded(10 * SOL);
        let r = h.run(&ix_init_config(payer, h.upgrade_authority, h.admin, h.treasury_dest, payer_fees));
        assert_eq!(code(&r), Some(err as u32), "{name}");
    }
}

#[test]
fn fake_treasury_is_rejected() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let fake = Pubkey::new_unique();
    h.set(fake, h.get(&treasury_pda()).unwrap()); // exact copy, wrong address
    let a = Action::withdraw(0, SOL, dest);
    let sig = key.sign(1, &a.digest(&v));
    ok(&h.run(&ix_write(owner, v, 0, &sig[..CHUNK])));
    let mut i = a.exec_ix(owner, v, buffer_pda(&v, 0, &sig[..CHUNK]), &sig[CHUNK..]);
    i.accounts[5].pubkey = fake;
    fails_with(&h.run(&i), E::WrongAddress);
}

#[test]
fn close_vault_to_own_wallet() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    ok(&h.exec(owner, v, &key, 1, &Action::close(0, owner)));
}

/// Defense in depth: a buffer whose content no longer matches the hash in its
/// address (impossible through the program, injected here) is rejected.
#[test]
fn buffer_content_must_match_its_address() {
    let h = H::new();
    let key = PqKey::new(1);
    let (owner, v) = h.vault(&key, 10 * SOL);
    let dest = h.funded(SOL);
    let a = Action::withdraw(0, SOL, dest);
    let good = key.sign(1, &a.digest(&v));
    let bad = key.sign(2, &a.digest(&v));
    ok(&h.run(&ix_write(owner, v, 0, &bad[..CHUNK])));
    let buf = buffer_pda(&v, 0, &bad[..CHUNK]);
    // Replace the content with another valid signature, without touching the hash.
    let mut acc = h.get(&buf).unwrap();
    let off = quantum_vault::state::pqsig::HEAD;
    acc.data[off..off + CHUNK].copy_from_slice(&good[..CHUNK]);
    h.set(buf, acc);
    fails_with(&h.run(&a.exec_ix(owner, v, buf, &good[CHUNK..])), E::WrongAccountType);
}
