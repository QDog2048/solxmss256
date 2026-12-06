//! Recovery: recovery key, fixed 7-day delay, cancellation by the main key
//! alone. One happy path + one test per check.
mod common;
use common::*;
use quantum_vault::{consts::RECOVERY_DELAY_SECS, error::VaultError as E, processor::tag, state::vault as V};
use solana_pubkey::Pubkey;

const T0: i64 = 1_765_000_000;

struct R {
    h: H,
    main: PqKey,
    rec: PqKey,
    new: PqKey,
    owner: Pubkey,
    v: Pubkey,
    heir: Pubkey,
}

/// Vault created (leaf 0), 10 SOL, recovery key registered (main 1, rec 0): nonce 1.
fn setup() -> R {
    let mut h = H::new();
    h.set_time(T0);
    let (main, rec, new) = (PqKey::new(1), PqKey::new(2), PqKey::new(3));
    let (owner, v) = h.vault(&main, 10 * SOL);
    ok(&h.set_recovery(owner, v, 0, &main, 1, Some((&rec, 0))));
    let heir = h.funded(SOL);
    R { h, main, rec, new, owner, v, heir }
}
/// Like `setup`, plus a pending request (rec 1, new key 0): nonce 2.
fn pending() -> R {
    let r = setup();
    ok(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &r.new, 0));
    r
}
fn byte(h: &H, v: &Pubkey, off: usize) -> u8 {
    h.get(v).unwrap().data[off]
}
fn key_at(h: &H, v: &Pubkey, off: usize) -> Vec<u8> {
    h.get(v).unwrap().data[off..off + 41].to_vec()
}
fn addr_at(h: &H, v: &Pubkey, off: usize) -> Pubkey {
    Pubkey::try_from(&h.get(v).unwrap().data[off..off + 32]).unwrap()
}
fn unlock(h: &H, v: &Pubkey) -> i64 {
    h.vault_u64(v, V::PENDING_UNLOCK) as i64
}

#[test]
fn layout_is_frozen() {
    assert_eq!(
        (V::AUTHORITY, V::REC_SET, V::REC_KEY, V::REC_KEY_INDEX, V::REC_NEXT_LEAF, V::NEXT_KEY_MIN_LEAF),
        (226, 258, 259, 300, 304, 308)
    );
    assert_eq!(
        (V::PENDING, V::PENDING_AUTHORITY, V::PENDING_KEY, V::PENDING_NEXT_LEAF, V::PENDING_KEY_INDEX, V::PENDING_UNLOCK, V::NEXT_KEY_MIN_KEY, V::LEN),
        (312, 313, 345, 386, 390, 394, 402, 448)
    );
    assert_eq!(RECOVERY_DELAY_SECS, 604_800);
}

#[test]
fn full_recovery_moves_wallet_and_key_after_exactly_seven_days() {
    let mut r = setup();
    let h = &r.h;
    assert_eq!(addr_at(h, &r.v, V::AUTHORITY), r.owner);
    assert_eq!((byte(h, &r.v, V::REC_SET), h.vault_u32(&r.v, V::REC_KEY_INDEX), h.vault_u32(&r.v, V::REC_NEXT_LEAF)), (1, 1, 1));
    assert_eq!(key_at(h, &r.v, V::REC_KEY), r.rec.pk.to_vec());

    ok(&h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &r.new, 0));
    assert_eq!(h.lamports(&r.heir), SOL, "both pqrec buffers are returned to the payer");
    assert_eq!(byte(h, &r.v, V::PENDING), 1);
    assert_eq!(addr_at(h, &r.v, V::PENDING_AUTHORITY), r.heir);
    assert_eq!(key_at(h, &r.v, V::PENDING_KEY), r.new.pk.to_vec());
    assert_eq!(unlock(h, &r.v), T0 + RECOVERY_DELAY_SECS);
    assert_eq!(h.vault_u64(&r.v, V::NONCE), 2);
    assert_eq!(h.vault_u32(&r.v, V::REC_NEXT_LEAF), 2);
    assert_eq!(h.vault_u32(&r.v, V::NEXT_KEY_MIN_LEAF), 1);

    // Too early, even by one second.
    fails_with(&h.run(&ix_finish_recovery(r.v)), E::RecoveryLocked);
    r.h.set_time(T0 + RECOVERY_DELAY_SECS - 1);
    fails_with(&r.h.run(&ix_finish_recovery(r.v)), E::RecoveryLocked);

    // During the delay, the owner can still act.
    ok(&r.h.exec(r.owner, r.v, &r.main, 2, &Action::withdraw(2, SOL, r.owner)));
    ok(&r.h.run(&ix_deposit(r.heir, r.v, SOL / 2)));

    // Permissionless, to the exact second.
    r.h.set_time(T0 + RECOVERY_DELAY_SECS);
    ok(&r.h.run(&ix_finish_recovery(r.v)));
    let h = &r.h;
    assert_eq!(addr_at(h, &r.v, V::AUTHORITY), r.heir);
    assert_eq!(addr_at(h, &r.v, V::OWNER), r.owner, "the original wallet stays in the seeds");
    assert_eq!(key_at(h, &r.v, V::PQ_KEY), r.new.pk.to_vec());
    assert_eq!((h.vault_u32(&r.v, V::NEXT_LEAF), h.vault_u32(&r.v, V::KEY_INDEX)), (1, 1));
    assert_eq!((byte(h, &r.v, V::PENDING), h.vault_u32(&r.v, V::NEXT_KEY_MIN_LEAF)), (0, 0));
    assert_eq!(h.vault_u64(&r.v, V::NONCE), 4);
    fails_with(&h.run(&ix_finish_recovery(r.v)), E::NoRecoveryPending);

    // The old wallet is rejected; so is the new wallet with the old key.
    fails_with(&h.exec(r.owner, r.v, &r.main, 3, &Action::withdraw(4, SOL, r.owner)), E::NotVaultOwner);
    fails_with(&h.exec(r.heir, r.v, &r.main, 3, &Action::withdraw(4, SOL, r.heir)), E::InvalidPqSignature);
    // New wallet + new key: withdrawal, then stake (vault seeds unchanged).
    let before = h.lamports(&r.heir);
    ok(&h.exec(r.heir, r.v, &r.new, 1, &Action::withdraw(4, SOL, r.heir)));
    assert!(h.lamports(&r.heir) > before);
    let vote = Pubkey::new_unique();
    h.set(vote, vote_account());
    ok(&h.exec(r.heir, r.v, &r.new, 2, &Action::stake(5, 0, 2 * SOL, vote)));
}

#[test]
fn main_key_alone_cancels_and_published_leaves_never_serve_again() {
    let mut r = pending();
    let stranger = r.h.funded(SOL);
    // The recovery key cannot cancel.
    let bad = r.rec.sign(5, &cancel_digest(&r.v, 2, FAR));
    fails_with(&r.h.cancel_recovery(stranger, r.v, 2, &r.rec, 5), E::InvalidPqSignature);
    // Any payer + the main key: the wallet (possibly compromised) is not needed.
    ok(&r.h.cancel_recovery(stranger, r.v, 2, &r.main, 2));
    // The failed attempt's buffer, now stale, goes back to its payer.
    ok(&r.h.run(&ix_close_rec(stranger, r.v, rec_buffer_pda(&r.v, 2, &bad[..CHUNK], &stranger))));
    assert_eq!(r.h.lamports(&stranger), SOL, "all the rent goes back to the payer");
    assert_eq!(byte(&r.h, &r.v, V::PENDING), 0);
    assert_eq!(r.h.vault_u32(&r.v, V::NEXT_LEAF), 3);
    assert_eq!(r.h.vault_u64(&r.v, V::NONCE), 3);
    assert_eq!(addr_at(&r.h, &r.v, V::PENDING_AUTHORITY), Pubkey::default());
    r.h.set_time(T0 + 10 * RECOVERY_DELAY_SECS);
    fails_with(&r.h.run(&ix_finish_recovery(r.v)), E::NoRecoveryPending);
    fails_with(&r.h.cancel_recovery(stranger, r.v, 3, &r.main, 3), E::NoRecoveryPending);

    // Cancelling removes the (possibly stolen) recovery phrase: no new request is possible.
    assert_eq!(byte(&r.h, &r.v, V::REC_SET), 0);
    fails_with(&r.h.start_recovery(r.heir, r.v, 3, &r.rec, 2, &r.new, 1), E::NoRecoveryKey);
    // The owner registers a fresh one; the recovery key counter never goes down.
    let rec2 = PqKey::new(12);
    fails_with(&r.h.set_recovery(r.owner, r.v, 3, &r.main, 3, Some((&rec2, 1))), E::LeafAlreadyUsed);
    ok(&r.h.set_recovery(r.owner, r.v, 3, &r.main, 4, Some((&rec2, 2))));
    // Leaf 0 of the key already published by the cancelled request: rejected for THIS key.
    fails_with(&r.h.start_recovery(r.heir, r.v, 4, &rec2, 3, &r.new, 0), E::LeafAlreadyUsed);
    ok(&r.h.start_recovery(r.heir, r.v, 4, &rec2, 3, &r.new, 1));
    assert_eq!(r.h.vault_u32(&r.v, V::NEXT_KEY_MIN_LEAF), 2);
}

#[test]
fn rotation_after_a_cancelled_request_cannot_reuse_its_leaf() {
    let r = pending();
    ok(&r.h.cancel_recovery(r.owner, r.v, 2, &r.main, 2));
    // Same next-index key, leaf already published: rejected.
    fails_with(&r.h.rotate(r.owner, r.v, 3, &r.main, 248, &r.new, 0), E::LeafAlreadyUsed);
    ok(&r.h.rotate(r.owner, r.v, 3, &r.main, 249, &r.new, 1));
    assert_eq!(r.h.vault_u32(&r.v, V::KEY_INDEX), 1);
    assert_eq!(r.h.vault_u32(&r.v, V::NEXT_KEY_MIN_LEAF), 0, "new next index, nothing published");
    // A registered recovery key cannot become the main key.
    let r = setup();
    fails_with(&r.h.rotate(r.owner, r.v, 1, &r.main, 248, &r.rec, 10), E::SameKey);
}

#[test]
fn rotation_and_recovery_changes_wait_for_the_pending_request() {
    let r = pending();
    fails_with(&r.h.rotate(r.owner, r.v, 2, &r.main, 248, &PqKey::new(4), 0), E::RecoveryPending);
    fails_with(&r.h.set_recovery(r.owner, r.v, 2, &r.main, 2, Some((&PqKey::new(5), 0))), E::RecoveryPending);
    fails_with(&r.h.set_recovery(r.owner, r.v, 2, &r.main, 2, None), E::RecoveryPending);
    let other = r.h.funded(SOL);
    fails_with(&r.h.start_recovery(other, r.v, 2, &r.rec, 2, &PqKey::new(6), 0), E::RecoveryPending);
}

#[test]
fn cancel_may_use_the_rotation_reserve() {
    let r = setup();
    // Ordinary leaves exhausted (the next one is 248).
    ok(&r.h.exec(r.owner, r.v, &r.main, 247, &Action::withdraw(1, SOL, r.owner)));
    ok(&r.h.start_recovery(r.heir, r.v, 2, &r.rec, 1, &r.new, 0));
    ok(&r.h.cancel_recovery(r.owner, r.v, 3, &r.main, 248));
    // The reserve stays reserved for everything else.
    fails_with(&r.h.exec(r.owner, r.v, &r.main, 249, &Action::withdraw(4, SOL, r.owner)), E::RotationRequired);
}

#[test]
fn start_requires_a_registered_recovery_key_and_its_signature() {
    let mut h = H::new();
    h.set_time(T0);
    let (main, rec, new) = (PqKey::new(1), PqKey::new(2), PqKey::new(3));
    let (_owner, v) = h.vault(&main, SOL);
    let heir = h.funded(SOL);
    fails_with(&h.start_recovery(heir, v, 0, &rec, 0, &new, 0), E::NoRecoveryKey);

    let r = setup();
    // Signed by the main key instead of the recovery key.
    fails_with(&r.h.start_recovery(r.heir, r.v, 1, &r.main, 7, &r.new, 0), E::InvalidPqSignature);
    // Recovery leaf already consumed by the set_recovery proof.
    fails_with(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 0, &r.new, 0), E::LeafAlreadyUsed);
    // New key = main key or recovery key.
    fails_with(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &r.main, 20), E::SameKey);
    fails_with(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &r.rec, 20), E::SameKey);
    // New key's proof in the reserve: rejected.
    fails_with(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &r.new, 248), E::RotationRequired);
    // Wrong nonce: the buffer itself is rejected.
    fails_with(&r.h.start_recovery(r.heir, r.v, 0, &r.rec, 1, &r.new, 0), E::BadNonce);
}

#[test]
fn start_binds_the_new_wallet_which_must_sign() {
    let r = setup();
    let p = start_params(&r.heir, &r.new.pk);
    let d = start_digest(&r.v, 1, FAR, &p);
    let (rs, ns) = (r.rec.sign(1, &d), r.new.sign(0, &d));
    for s in [&rs, &ns] {
        ok(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &s[..CHUNK])));
    }
    let mut i = ix_start_recovery(r.heir, r.v, 1, FAR, &p, &rs, &ns);
    i.accounts[0].is_signer = false;
    fails_with(&r.h.run(&i), E::MissingSignature);
    // Another signer cannot take over the request signed for `heir`.
    let thief = r.h.funded(SOL);
    let mut i = ix_start_recovery(r.heir, r.v, 1, FAR, &p, &rs, &ns);
    i.accounts[0].pubkey = thief;
    fails_with(&r.h.run(&i), E::WrongDestination);
    // Parameters rewritten for `thief`: the signature no longer covers the message.
    let p2 = start_params(&thief, &r.new.pk);
    let i = ix_start_recovery(thief, r.v, 1, FAR, &p2, &rs, &ns);
    let mut i2 = i.clone();
    i2.accounts[2].pubkey = rec_buffer_pda(&r.v, 1, &rs[..CHUNK], &thief);
    i2.accounts[3].pubkey = rec_buffer_pda(&r.v, 1, &ns[..CHUNK], &thief);
    for s in [&rs, &ns] {
        ok(&r.h.run(&ix_write_rec(thief, r.v, 1, &s[..CHUNK])));
    }
    fails_with(&r.h.run(&i2), E::InvalidPqSignature);
    ok(&r.h.run(&ix_start_recovery(r.heir, r.v, 1, FAR, &p, &rs, &ns)));
}

#[test]
fn expired_start_and_cancel_are_rejected() {
    let mut r = setup();
    r.h.warp(1_000);
    let p = start_params(&r.heir, &r.new.pk);
    let d = start_digest(&r.v, 1, 999, &p);
    let (rs, ns) = (r.rec.sign(1, &d), r.new.sign(0, &d));
    for s in [&rs, &ns] {
        ok(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &s[..CHUNK])));
    }
    fails_with(&r.h.run(&ix_start_recovery(r.heir, r.v, 1, 999, &p, &rs, &ns)), E::Expired);

    ok(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 2, &r.new, 1));
    let s = r.main.sign(2, &cancel_digest(&r.v, 2, 999));
    ok(&r.h.run(&ix_write_rec(r.owner, r.v, 2, &s[..CHUNK])));
    fails_with(&r.h.run(&ix_cancel_recovery(r.owner, r.v, 2, 999, &s)), E::Expired);
}

#[test]
fn closed_vault_cannot_be_recovered() {
    let mut r = pending();
    ok(&r.h.exec(r.owner, r.v, &r.main, 2, &Action::close(2, r.owner)));
    r.h.set_time(T0 + RECOVERY_DELAY_SECS);
    fails_with(&r.h.run(&ix_finish_recovery(r.v)), E::VaultClosed);

    let r = setup();
    ok(&r.h.exec(r.owner, r.v, &r.main, 2, &Action::close(1, r.owner)));
    fails_with(&r.h.start_recovery(r.heir, r.v, 2, &r.rec, 1, &r.new, 0), E::VaultClosed);
}

#[test]
fn set_recovery_needs_both_factors_and_a_fresh_key() {
    let r = setup();
    // Without the wallet: the buffer itself is rejected.
    let stranger = r.h.funded(SOL);
    fails_with(&r.h.set_recovery(stranger, r.v, 1, &r.main, 2, Some((&PqKey::new(7), 0))), E::NotVaultOwner);
    // Without the main key.
    fails_with(&r.h.set_recovery(r.owner, r.v, 1, &PqKey::new(9), 2, Some((&PqKey::new(7), 0))), E::InvalidPqSignature);
    // Main key as recovery key: two counters for the same tree.
    fails_with(&r.h.set_recovery(r.owner, r.v, 1, &r.main, 2, Some((&r.main, 30))), E::SameKey);
    fails_with(&r.h.set_recovery(r.owner, r.v, 1, &r.main, 2, Some((&r.rec, 30))), E::SameKey);
    // Replacement: new index, counter of the new key.
    let rec2 = PqKey::new(8);
    ok(&r.h.set_recovery(r.owner, r.v, 1, &r.main, 2, Some((&rec2, 4))));
    assert_eq!((r.h.vault_u32(&r.v, V::REC_KEY_INDEX), r.h.vault_u32(&r.v, V::REC_NEXT_LEAF)), (2, 5));
    // The old recovery key is worthless now.
    fails_with(&r.h.start_recovery(r.heir, r.v, 2, &r.rec, 1, &r.new, 0), E::InvalidPqSignature);
    // Removal.
    ok(&r.h.set_recovery(r.owner, r.v, 2, &r.main, 3, None));
    assert_eq!(byte(&r.h, &r.v, V::REC_SET), 0);
    assert_eq!(key_at(&r.h, &r.v, V::REC_KEY), vec![0u8; 41]);
    fails_with(&r.h.start_recovery(r.heir, r.v, 3, &rec2, 5, &r.new, 0), E::NoRecoveryKey);
    fails_with(&r.h.set_recovery(r.owner, r.v, 3, &r.main, 4, None), E::NoRecoveryKey);
}

#[test]
fn set_recovery_rejects_malformed_accounts() {
    let r = setup();
    let zero = [0u8; 41];
    let d = set_recovery_digest(&r.v, 1, FAR, &zero);
    let ms = r.main.sign(2, &d);
    let extra = PqKey::new(7).sign(0, &d);
    // Removal with a second buffer and a second tail: rejected.
    fails_with(&r.h.run(&ix_set_recovery(r.owner, r.v, 1, &zero, &ms, Some(&extra))), E::InvalidInstruction);
    // Adding without a second buffer: rejected.
    let mut i = ix_set_recovery(r.owner, r.v, 1, &PqKey::new(7).pk, &ms, Some(&extra));
    i.accounts.pop();
    fails_with(&r.h.run(&i), E::InvalidInstruction);
}

#[test]
fn recovery_buffers_and_signature_buffers_never_mix() {
    let r = setup();
    // A pqrec buffer cannot be used for a withdrawal.
    let a = Action::withdraw(1, SOL, r.owner);
    let s = r.main.sign(2, &a.digest(&r.v));
    ok(&r.h.run(&ix_write_rec(r.owner, r.v, 1, &s[..CHUNK])));
    let i = a.exec_ix(r.owner, r.v, rec_buffer_pda(&r.v, 1, &s[..CHUNK], &r.owner), &s[CHUNK..]);
    fails_with(&r.h.run(&i), E::WrongAccountType);

    // A pqsig buffer cannot be used for a cancellation.
    let r = pending();
    let s = r.main.sign(2, &cancel_digest(&r.v, 2, FAR));
    ok(&r.h.run(&ix_write(r.owner, r.v, 2, &s[..CHUNK])));
    let mut i = ix_cancel_recovery(r.owner, r.v, 2, FAR, &s);
    i.accounts[2].pubkey = buffer_pda(&r.v, 2, &s[..CHUNK]);
    fails_with(&r.h.run(&i), E::WrongAccountType);
}

#[test]
fn stale_recovery_buffer_rent_goes_back_to_its_payer_only() {
    let r = setup();
    let mut head = vec![9u8; CHUNK];
    head[..4].copy_from_slice(&7u32.to_be_bytes());
    let buf = rec_buffer_pda(&r.v, 1, &head, &r.heir);
    ok(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &head)));
    // Idempotent: the same write changes nothing.
    ok(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &head)));
    let paid = SOL - r.h.lamports(&r.heir);
    assert!(paid > 0);
    fails_with(&r.h.run(&ix_close_rec(r.heir, r.v, buf)), E::BufferInUse);
    ok(&r.h.exec(r.owner, r.v, &r.main, 2, &Action::withdraw(1, SOL, r.owner)));
    fails_with(&r.h.run(&ix_close_rec(r.owner, r.v, buf)), E::WrongDestination);
    ok(&r.h.run(&ix_close_rec(r.heir, r.v, buf)));
    assert_eq!(r.h.lamports(&r.heir), SOL);
    assert!(r.h.get(&buf).is_none());
    // pqsig buffers are not closed by this instruction.
    let sb = buffer_pda(&r.v, 2, &head);
    ok(&r.h.run(&ix_write(r.owner, r.v, 2, &head)));
    ok(&r.h.exec(r.owner, r.v, &r.main, 3, &Action::withdraw(2, SOL, r.owner)));
    fails_with(&r.h.run(&ix_close_rec(r.owner, r.v, sb)), E::WrongAccountType);
}

#[test]
fn unknown_and_truncated_recovery_instructions_fail_cleanly() {
    let r = pending();
    fails(&r.h.run(&ix(vec![tag::FINISH_RECOVERY, 0], vec![]))); // wrong number of accounts
    fails_with(&r.h.run(&ix(vec![tag::FINISH_RECOVERY, 1], vec![])), E::InvalidInstruction);
    fails_with(&r.h.run(&ix(vec![tag::START_RECOVERY, 1, 2, 3], vec![])), E::InvalidInstruction);
    fails_with(&r.h.run(&ix(vec![21], vec![])), E::InvalidInstruction);
}

#[test]
fn front_runner_with_copied_buffers_cannot_redirect_the_request() {
    // Signature heads are public from tx 1 on: a third party can copy them into
    // ITS OWN buffers (payer = itself) and try to send the request to its own wallet.
    let r = setup();
    let thief = r.h.funded(SOL);
    let p = start_params(&r.heir, &r.new.pk);
    let d = start_digest(&r.v, 1, FAR, &p);
    let (rs, ns) = (r.rec.sign(1, &d), r.new.sign(0, &d));
    for s in [&rs, &ns] {
        ok(&r.h.run(&ix_write_rec(thief, r.v, 1, &s[..CHUNK])));
    }
    // Signer = thief, signed parameters = heir: rejected (the parameters name the wallet).
    let mut i = ix_start_recovery(thief, r.v, 1, FAR, &p, &rs, &ns);
    i.data = ix_start_recovery(r.heir, r.v, 1, FAR, &p, &rs, &ns).data;
    fails_with(&r.h.run(&i), E::WrongDestination);
    assert_eq!(byte(&r.h, &r.v, V::PENDING), 0);
}

#[test]
fn cancel_cannot_reuse_a_spent_main_leaf() {
    let r = pending();
    // Leaf 1 of the main key: consumed by set_recovery.
    fails_with(&r.h.cancel_recovery(r.owner, r.v, 2, &r.main, 1), E::LeafAlreadyUsed);
    assert_eq!(byte(&r.h, &r.v, V::PENDING), 1);
}

#[test]
fn recovery_buffer_only_for_the_current_nonce() {
    let r = setup();
    let mut head = vec![5u8; CHUNK];
    head[..4].copy_from_slice(&3u32.to_be_bytes());
    fails_with(&r.h.run(&ix_write_rec(r.heir, r.v, 0, &head)), E::BadNonce);
    fails_with(&r.h.run(&ix_write_rec(r.heir, r.v, 2, &head)), E::BadNonce);
    ok(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &head)));
}

#[test]
fn poisoned_recovery_buffer_is_refused() {
    // Found in a security review: a buffer whose "leaf" lies outside the tree would make clients skip every leaf.
    let r = setup();
    for leaf in [256u32, u32::MAX] {
        let mut head = vec![0u8; CHUNK];
        head[..4].copy_from_slice(&leaf.to_be_bytes());
        fails_with(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &head)), E::BufferOutOfRange);
    }
    fails_with(&r.h.run(&ix_write_rec(r.heir, r.v, 1, &[0, 0, 1])), E::BufferOutOfRange);
}

#[test]
fn copied_cancel_buffer_cannot_block_the_owner() {
    // Found in a security review: the thief copies the head of the owner's cancellation first. The address
    // includes the payer: the copy is the THIEF'S buffer, the owner's is still created and the cancellation goes through.
    let r = pending();
    let thief = r.h.funded(SOL);
    let s = r.main.sign(2, &cancel_digest(&r.v, 2, FAR));
    ok(&r.h.run(&ix_write_rec(thief, r.v, 2, &s[..CHUNK])));
    ok(&r.h.cancel_recovery(r.owner, r.v, 2, &r.main, 2));
    assert_eq!(byte(&r.h, &r.v, V::PENDING), 0);
    // The thief's stale buffer returns its rent to the thief only.
    ok(&r.h.run(&ix_close_rec(thief, r.v, rec_buffer_pda(&r.v, 2, &s[..CHUNK], &thief))));
}

#[test]
fn a_hostile_request_cannot_freeze_rotation() {
    // Found in a security review: a request with an arbitrary key proven at leaf 247. Once cancelled, it must
    // not raise the minimum for OTHER keys: the owner rotates starting from leaf 0.
    let r = setup();
    let junk = PqKey::new(40);
    ok(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &junk, 247));
    ok(&r.h.cancel_recovery(r.owner, r.v, 2, &r.main, 2));
    ok(&r.h.rotate(r.owner, r.v, 3, &r.main, 248, &r.new, 0));
    assert_eq!(r.h.vault_u32(&r.v, V::KEY_INDEX), 1);
}

#[test]
fn a_hostile_request_cannot_raise_the_minimum_of_another_requests_key() {
    // Same issue, request side: after a cancelled request proven at leaf 247 with an arbitrary
    // key, a new request with ANOTHER key starts from leaf 0.
    let r = setup();
    let junk = PqKey::new(41);
    ok(&r.h.start_recovery(r.heir, r.v, 1, &r.rec, 1, &junk, 247));
    ok(&r.h.cancel_recovery(r.owner, r.v, 2, &r.main, 2));
    let rec2 = PqKey::new(13);
    ok(&r.h.set_recovery(r.owner, r.v, 3, &r.main, 3, Some((&rec2, 2))));
    ok(&r.h.start_recovery(r.heir, r.v, 4, &rec2, 3, &r.new, 0));
    // The minimum now tracks this request's key, which just published its leaf 0.
    assert_eq!(r.h.vault_u32(&r.v, V::NEXT_KEY_MIN_LEAF), 1);
}
