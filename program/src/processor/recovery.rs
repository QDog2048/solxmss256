//! Vault recovery: a second XMSS key, derived from a second
//! 24-word phrase, can hand the vault over to a new wallet and a new
//! main key, after a fixed 7-day delay during which the main key
//! alone can cancel.
//!
//! The whole path is post-quantum: starting requires the recovery key,
//! cancelling requires the main key; neither step depends on Ed25519.
//!
//! Leaf rules:
//! - recovery keys share a counter that never goes down
//!   (`REC_NEXT_LEAF`): re-registering an old key does not reopen its leaves;
//! - a request's new key is recorded with its leaf (`NEXT_KEY_MIN_*`):
//!   if THIS key becomes a candidate again (rotation, new request), its leaf must
//!   be higher. Other keys are not affected.
//! - cancelling also removes the recovery key: a thief of the phrase cannot
//!   start another request; the owner registers a fresh one afterwards.
use super::accounts::{addr_bytes, read_vault};
use super::pq::{Header, REC, authorize, check_buffer, read_header, store_head, verify_buffered};
use crate::consts::*;
use crate::error::VaultError;
use crate::message::{self, ACTION_CANCEL_RECOVERY, ACTION_SET_RECOVERY, ACTION_START_RECOVERY};
use crate::state::{self, pqrec, vault};
use crate::util::*;
use pinocchio::{
    AccountView, Address, ProgramResult,
    sysvars::{Sysvar, clock::Clock},
};

const ZERO_KEY: [u8; PQ_PUBLIC_KEY_LEN] = [0u8; PQ_PUBLIC_KEY_LEN];

fn digest(program_id: &Address, vlt: &AccountView, action: u8, h: &Header, params: &[u8]) -> [u8; 32] {
    message::digest(&addr_bytes(program_id), &addr_bytes(vlt.address()), action, h.nonce, h.expiry_slot, h.max_fee_bps, params)
}

/// Closes a `pqrec` buffer and returns its rent to the recorded payer, which must be `to`.
fn close_rec_buffer(buf: &mut AccountView, to: &mut AccountView) -> ProgramResult {
    {
        let d = buf.try_borrow()?;
        if state::slice(&d, pqrec::PAYER, 32)? != to.address().as_ref() {
            return Err(VaultError::WrongDestination.into());
        }
    }
    let lamports = buf.lamports();
    move_lamports(buf, to, lamports)?;
    buf.close()
}

/// [payer s,w][vault][buffer w][system] — data: nonce u64 | signature head
/// `pqrec` buffer, written by any payer (the vault wallet may be lost
/// or compromised). Same write-once rule as write_pq_sig, current nonce only.
pub fn write_pq_rec(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [payer, vlt, buf, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let nonce = r.u64()?;
    let head = r.rest();
    if head.len() < 4 || head.len() > PQ_SIGNATURE_LEN {
        return Err(VaultError::BufferOutOfRange.into());
    }
    // Clients read the leaf from the first 4 bytes (big-endian): outside the
    // tree, it is a poisoned buffer that would make them skip every leaf.
    if u32::from_be_bytes(state::bytes(head, 0)?) >= LEAVES {
        return Err(VaultError::BufferOutOfRange.into());
    }
    require_signer(payer)?;
    require_writable(payer)?;
    require_writable(buf)?;
    require_system_program(system)?;
    require_distinct(&[payer.address(), vlt.address(), buf.address()])?;
    let v = read_vault(program_id, vlt)?;
    if nonce != v.nonce {
        return Err(VaultError::BadNonce.into());
    }
    store_head(program_id, REC, payer, vlt, buf, nonce, head)
}

/// [payer s,w][vault][buffer w] — data: empty.
/// The payer recovers the rent of a STALE `pqrec` buffer (nonce < vault nonce).
pub fn close_pq_rec(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [payer, vlt, buf] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    Reader::new(data).finish()?;
    require_signer(payer)?;
    require_writable(payer)?;
    require_writable(buf)?;
    require_distinct(&[payer.address(), vlt.address(), buf.address()])?;
    let v = read_vault(program_id, vlt)?;
    let buf_nonce = check_buffer(program_id, REC, buf, vlt.address(), None)?;
    if buf_nonce >= v.nonce {
        return Err(VaultError::BufferInUse.into());
    }
    close_rec_buffer(buf, payer)
}

/// [owner s,w][vault w][main key buffer w (pqsig)][recovery key buffer w (pqsig) — only when adding]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | recovery key 41 (zeros = remove) |
///        main tail length u16 | main tail | recovery tail
/// The usual two factors (Ed25519 + main key) authorize; the recovery
/// key signs the same message to prove it works. Its leaf is consumed.
pub fn set_recovery(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let (owner, vlt, buf, buf_rec) = match accounts {
        [o, v, b] => (o, v, b, None),
        [o, v, b, br] => (o, v, b, Some(br)),
        _ => return Err(VaultError::InvalidInstruction.into()),
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::SET_RECOVERY_PARAMS_LEN)?;
    let main_tail_len = r.u16()? as usize;
    let main_tail = r.take(main_tail_len)?;
    let rec_tail = r.rest();
    let rec_key: [u8; PQ_PUBLIC_KEY_LEN] = params.try_into().map_err(|_| VaultError::InvalidInstruction)?;
    let removing = rec_key == ZERO_KEY;
    // Removal: no recovery buffer and no recovery signature tail. Adding: both.
    if removing != buf_rec.is_none() || removing != rec_tail.is_empty() {
        return Err(VaultError::InvalidInstruction.into());
    }
    match &buf_rec {
        Some(br) => {
            require_writable(br)?;
            require_distinct(&[owner.address(), vlt.address(), buf.address(), br.address()])?;
        }
        None => require_distinct(&[owner.address(), vlt.address(), buf.address()])?,
    }

    let v = authorize(program_id, owner, vlt, buf, ACTION_SET_RECOVERY, &h, params, main_tail, false)?;
    if v.status != vault::STATUS_OPEN {
        return Err(VaultError::VaultClosed.into());
    }
    if v.pending {
        return Err(VaultError::RecoveryPending.into());
    }

    match buf_rec {
        None => {
            if !v.rec_set {
                return Err(VaultError::NoRecoveryKey.into());
            }
            // REC_NEXT_LEAF is kept: it never goes down.
            let mut d = vlt.try_borrow_mut()?;
            state::put(&mut d, vault::REC_SET, &[0])?;
            state::put(&mut d, vault::REC_KEY, &ZERO_KEY)?;
        }
        Some(br) => {
            // A key already used elsewhere in this vault would restart from a wrong counter.
            if rec_key == v.pq_key || (v.rec_set && rec_key == v.rec_key) {
                return Err(VaultError::SameKey.into());
            }
            let d = digest(program_id, vlt, ACTION_SET_RECOVERY, &h, params);
            // The proof is in a pqsig buffer for the same nonce (written by the owner).
            let proof_leaf = verify_buffered(program_id, super::pq::SIG, br, vlt.address(), h.nonce, &rec_key, &d, rec_tail)?;
            if proof_leaf < v.rec_next_leaf {
                return Err(VaultError::LeafAlreadyUsed.into());
            }
            let next = proof_leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
            let idx = v.rec_key_index.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
            {
                let mut d = vlt.try_borrow_mut()?;
                state::put(&mut d, vault::REC_SET, &[1])?;
                state::put(&mut d, vault::REC_KEY, &rec_key)?;
                state::put(&mut d, vault::REC_KEY_INDEX, &idx.to_le_bytes())?;
                state::put(&mut d, vault::REC_NEXT_LEAF, &next.to_le_bytes())?;
            }
            super::pq::close_buffer(br, owner)?;
        }
    }
    super::pq::close_buffer(buf, owner)
}

/// [new wallet s,w][vault w][recovery key buffer w (pqrec)][new key buffer w (pqrec)]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | new wallet 32 | new key 41 |
///        recovery tail length u16 | recovery tail | new key tail
/// Opens a request executable after RECOVERY_DELAY_SECS. No signature from the current wallet.
pub fn start_recovery(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [new_auth, vlt, buf_rec, buf_new] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::START_RECOVERY_PARAMS_LEN)?;
    let rec_tail_len = r.u16()? as usize;
    let rec_tail = r.take(rec_tail_len)?;
    let new_tail = r.rest();
    let new_key: [u8; PQ_PUBLIC_KEY_LEN] =
        state::bytes(params, 32).map_err(|_| VaultError::InvalidInstruction)?;
    if state::slice(params, 0, 32)? != new_auth.address().as_ref() {
        return Err(VaultError::WrongDestination.into());
    }
    require_signer(new_auth)?; // the new wallet proves it exists and is controlled
    require_writable(new_auth)?;
    require_writable(vlt)?;
    require_writable(buf_rec)?;
    require_writable(buf_new)?;
    require_distinct(&[new_auth.address(), vlt.address(), buf_rec.address(), buf_new.address()])?;

    let v = read_vault(program_id, vlt)?;
    if v.status != vault::STATUS_OPEN {
        return Err(VaultError::VaultClosed.into());
    }
    if !v.rec_set {
        return Err(VaultError::NoRecoveryKey.into());
    }
    if v.pending {
        return Err(VaultError::RecoveryPending.into());
    }
    if h.nonce != v.nonce {
        return Err(VaultError::BadNonce.into());
    }
    let clock = Clock::get()?;
    if clock.slot > h.expiry_slot {
        return Err(VaultError::Expired.into());
    }
    if new_key == v.pq_key || new_key == v.rec_key {
        return Err(VaultError::SameKey.into());
    }

    let d = digest(program_id, vlt, ACTION_START_RECOVERY, &h, params);
    let rec_leaf = verify_buffered(program_id, REC, buf_rec, vlt.address(), v.nonce, &v.rec_key, &d, rec_tail)?;
    if rec_leaf < v.rec_next_leaf {
        return Err(VaultError::LeafAlreadyUsed.into());
    }
    let proof_leaf = verify_buffered(program_id, REC, buf_new, vlt.address(), v.nonce, &new_key, &d, new_tail)?;
    if proof_leaf > LAST_ORDINARY_LEAF {
        return Err(VaultError::RotationRequired.into());
    }
    if new_key == v.next_key_min_key && proof_leaf < v.next_key_min_leaf {
        return Err(VaultError::LeafAlreadyUsed.into());
    }

    let rec_next = rec_leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let new_next = proof_leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let new_index = v.key_index.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let nonce = v.nonce.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let unlock = clock.unix_timestamp.checked_add(RECOVERY_DELAY_SECS).ok_or(VaultError::ArithmeticOverflow)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::REC_NEXT_LEAF, &rec_next.to_le_bytes())?;
        // Even if the request is cancelled, this leaf of this key is published.
        state::put(&mut d, vault::NEXT_KEY_MIN_LEAF, &new_next.to_le_bytes())?;
        state::put(&mut d, vault::NEXT_KEY_MIN_KEY, &new_key)?;
        state::put(&mut d, vault::PENDING, &[1])?;
        state::put(&mut d, vault::PENDING_AUTHORITY, new_auth.address().as_ref())?;
        state::put(&mut d, vault::PENDING_KEY, &new_key)?;
        state::put(&mut d, vault::PENDING_NEXT_LEAF, &new_next.to_le_bytes())?;
        state::put(&mut d, vault::PENDING_KEY_INDEX, &new_index.to_le_bytes())?;
        state::put(&mut d, vault::PENDING_UNLOCK, &unlock.to_le_bytes())?;
        // Pending buffers of the current wallet become stale.
        state::put(&mut d, vault::NONCE, &nonce.to_le_bytes())?;
    }
    close_rec_buffer(buf_rec, new_auth)?;
    close_rec_buffer(buf_new, new_auth)
}

fn clear_pending(vlt: &mut AccountView) -> ProgramResult {
    let mut d = vlt.try_borrow_mut()?;
    state::put(&mut d, vault::PENDING, &[0])?;
    state::put(&mut d, vault::PENDING_AUTHORITY, &[0u8; 32])?;
    state::put(&mut d, vault::PENDING_KEY, &ZERO_KEY)?;
    state::put(&mut d, vault::PENDING_NEXT_LEAF, &0u32.to_le_bytes())?;
    state::put(&mut d, vault::PENDING_KEY_INDEX, &0u32.to_le_bytes())?;
    state::put(&mut d, vault::PENDING_UNLOCK, &0i64.to_le_bytes())?;
    Ok(())
}

/// [payer s,w][vault w][main key buffer w (pqrec)]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | signature tail
/// Main key ALONE: neither the current wallet (possibly compromised) nor the
/// recovery key. The rotation reserve is usable: an owner out of
/// ordinary leaves must always be able to cancel.
pub fn cancel_recovery(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [payer, vlt, buf] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let tail = r.rest();
    require_signer(payer)?;
    require_writable(payer)?;
    require_writable(vlt)?;
    require_writable(buf)?;
    require_distinct(&[payer.address(), vlt.address(), buf.address()])?;

    let v = read_vault(program_id, vlt)?;
    if !v.pending {
        return Err(VaultError::NoRecoveryPending.into());
    }
    if h.nonce != v.nonce {
        return Err(VaultError::BadNonce.into());
    }
    if Clock::get()?.slot > h.expiry_slot {
        return Err(VaultError::Expired.into());
    }
    let d = digest(program_id, vlt, ACTION_CANCEL_RECOVERY, &h, &[]);
    let leaf = verify_buffered(program_id, REC, buf, vlt.address(), v.nonce, &v.pq_key, &d, tail)?;
    if leaf < v.next_leaf {
        return Err(VaultError::LeafAlreadyUsed.into());
    }
    let next_leaf = leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let nonce = v.nonce.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    clear_pending(vlt)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::NEXT_LEAF, &next_leaf.to_le_bytes())?;
        state::put(&mut d, vault::NONCE, &nonce.to_le_bytes())?;
        // The recovery phrase that was used may be stolen: it stops being valid.
        state::put(&mut d, vault::REC_SET, &[0])?;
        state::put(&mut d, vault::REC_KEY, &ZERO_KEY)?;
    }
    close_rec_buffer(buf, payer)
}

/// [vault w] — data: empty. Permissionless, once the delay has elapsed.
pub fn finish_recovery(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [vlt] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    Reader::new(data).finish()?;
    require_writable(vlt)?;
    let v = read_vault(program_id, vlt)?;
    if v.status != vault::STATUS_OPEN {
        return Err(VaultError::VaultClosed.into());
    }
    if !v.pending {
        return Err(VaultError::NoRecoveryPending.into());
    }
    let (auth, key, next_leaf, key_index, unlock) = {
        let d = vlt.try_borrow()?;
        (
            state::bytes::<32>(&d, vault::PENDING_AUTHORITY)?,
            state::bytes::<PQ_PUBLIC_KEY_LEN>(&d, vault::PENDING_KEY)?,
            state::bytes::<4>(&d, vault::PENDING_NEXT_LEAF)?,
            state::bytes::<4>(&d, vault::PENDING_KEY_INDEX)?,
            state::i64_at(&d, vault::PENDING_UNLOCK)?,
        )
    };
    if Clock::get()?.unix_timestamp < unlock {
        return Err(VaultError::RecoveryLocked.into());
    }
    let nonce = v.nonce.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    clear_pending(vlt)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::AUTHORITY, &auth)?;
        state::put(&mut d, vault::PQ_KEY, &key)?;
        state::put(&mut d, vault::NEXT_LEAF, &next_leaf)?;
        state::put(&mut d, vault::KEY_INDEX, &key_index)?;
        state::put(&mut d, vault::NEXT_KEY_MIN_LEAF, &0u32.to_le_bytes())?;
        state::put(&mut d, vault::NEXT_KEY_MIN_KEY, &ZERO_KEY)?;
        state::put(&mut d, vault::NONCE, &nonce.to_le_bytes())?;
    }
    Ok(())
}
