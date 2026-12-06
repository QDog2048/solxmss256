//! Actions protected by the dual signature Ed25519 (owner signing the
//! transaction) + XMSS (signature stored in a buffer account).
//!
//! Order enforced in `authorize`:
//! 1. accounts validated  2. nonce == vault.nonce  3. not expired
//! 4. digest RECOMPUTED on-chain  5. XMSS signature verified
//! 6. leaf >= next_leaf (read after verification)  7. vault state advanced
//! 8. buffer closed — and only then, fund movements.
use super::accounts::{VaultView, addr_bytes, check_treasury, load_config, load_vault};
use crate::consts::*;
use crate::error::VaultError;
use crate::message::{self, ACTION_CLOSE, ACTION_ROTATE, ACTION_WITHDRAW};
use crate::state::{self, DISC_PQREC, DISC_PQSIG, VERSION, pqrec, pqsig, vault};
use crate::util::*;
use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::Seed,
    error::ProgramError,
    sysvars::{Sysvar, clock::Clock},
};
use solana_xmss::{Signature, VerifyingKey};

pub(super) struct Header {
    pub nonce: u64,
    pub expiry_slot: u64,
    pub max_fee_bps: u16,
}

pub(super) fn read_header(r: &mut Reader) -> Result<Header, VaultError> {
    Ok(Header { nonce: r.u64()?, expiry_slot: r.u64()?, max_fee_bps: r.u16()? })
}

fn keccak(data: &[u8]) -> [u8; 32] {
    solana_keccak_hasher::hashv(&[data]).to_bytes()
}

/// Two buffer spaces, same offsets: `pqsig` (written by the vault wallet)
/// and `pqrec` (written by any payer, for recovery).
/// Different discriminator, seed and length: a buffer from one space is
/// never accepted in the other.
#[derive(Clone, Copy)]
pub(super) struct Kind {
    disc: u8,
    seed: &'static [u8],
    len: usize,
}
pub(super) const SIG: Kind = Kind { disc: DISC_PQSIG, seed: SEED_PQSIG, len: pqsig::LEN };
pub(super) const REC: Kind = Kind { disc: DISC_PQREC, seed: SEED_PQREC, len: pqrec::LEN };

/// The buffer must belong to THIS vault (and THIS nonce if requested), at
/// the exact PDA address, and its content must match the hash in the seeds.
pub(super) fn check_buffer(program_id: &Address, k: Kind, buf: &AccountView, vault_addr: &Address, nonce: Option<u64>) -> Result<u64, ProgramError> {
    require_owned_by(buf, program_id)?;
    let d = buf.try_borrow()?;
    state::check_header(&d, k.disc, k.len)?;
    if state::slice(&d, pqsig::VAULT, 32)? != vault_addr.as_ref() {
        return Err(VaultError::WrongAccountType.into());
    }
    let n: [u8; 8] = state::bytes(&d, pqsig::NONCE)?;
    let buf_nonce = u64::from_le_bytes(n);
    if let Some(expected) = nonce
        && buf_nonce != expected
    {
        return Err(VaultError::BadNonce.into());
    }
    let hash: [u8; 32] = state::bytes(&d, pqsig::HEAD_HASH)?;
    let head_len = state::u16_at(&d, pqsig::HEAD_LEN)? as usize;
    if head_len == 0 || head_len > PQ_SIGNATURE_LEN || keccak(state::slice(&d, pqsig::HEAD, head_len)?) != hash {
        return Err(VaultError::WrongAccountType.into());
    }
    let bump = state::u8_at(&d, pqsig::BUMP)?;
    if k.disc == DISC_PQREC {
        let payer: [u8; 32] = state::bytes(&d, pqrec::PAYER)?;
        require_pda(buf, &[k.seed, vault_addr.as_ref(), &n, &hash, &payer, &[bump]], program_id)?;
    } else {
        require_pda(buf, &[k.seed, vault_addr.as_ref(), &n, &hash, &[bump]], program_id)?;
    }
    Ok(buf_nonce)
}

pub(super) fn close_buffer(buf: &mut AccountView, owner: &mut AccountView) -> ProgramResult {
    let lamports = buf.lamports();
    move_lamports(buf, owner, lamports)?;
    buf.close()
}

/// [owner s,w][vault][buffer w][system] — data: nonce u64 | signature head
/// Write-once. The address depends on the content: a third party can only create
/// an identical buffer at this address. Resending the same tx has no effect.
pub fn write_pq_sig(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let nonce = r.u64()?;
    let head = r.rest();
    if head.is_empty() || head.len() > PQ_SIGNATURE_LEN {
        return Err(VaultError::BufferOutOfRange.into());
    }
    require_signer(owner)?;
    require_writable(owner)?;
    require_writable(buf)?;
    require_system_program(system)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address()])?;
    let v = load_vault(program_id, vlt, owner)?;
    // Current nonce only: a signature cannot be prepared ahead of time.
    if nonce != v.nonce {
        return Err(VaultError::BadNonce.into());
    }

    store_head(program_id, SIG, owner, vlt, buf, nonce, head)
}

/// [owner s,w][vault (not yet created)][buffer w][system] — data: vault_id u64 | head
/// Buffer for the key proof of possession, BEFORE create_vault.
/// Nonce 0; same write-once rule as write_pq_sig.
pub fn write_pq_sig_new(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let id = r.u64()?.to_le_bytes();
    let head = r.rest();
    if head.is_empty() || head.len() > PQ_SIGNATURE_LEN {
        return Err(VaultError::BufferOutOfRange.into());
    }
    require_signer(owner)?;
    require_writable(owner)?;
    require_writable(buf)?;
    require_system_program(system)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address()])?;
    find_pda(vlt, &[SEED_VAULT, owner.address().as_ref(), &id], program_id)?;
    if vlt.owned_by(program_id) {
        return Err(VaultError::AlreadyInitialized.into());
    }
    store_head(program_id, SIG, owner, vlt, buf, 0, head)
}

/// Idempotent creation of a write-once buffer.
/// For `REC`, the payer is recorded (it gets the rent back).
pub(super) fn store_head(program_id: &Address, k: Kind, owner: &AccountView, vlt: &AccountView, buf: &mut AccountView, nonce: u64, head: &[u8]) -> ProgramResult {
    let n = nonce.to_le_bytes();
    let hash = keccak(head);
    let rec = k.disc == DISC_PQREC;
    let payer = owner.address().as_ref();
    let bump = if rec {
        find_pda(buf, &[k.seed, vlt.address().as_ref(), &n, &hash, payer], program_id)?
    } else {
        find_pda(buf, &[k.seed, vlt.address().as_ref(), &n, &hash], program_id)?
    };
    if buf.owned_by(program_id) {
        // Already written, necessarily with this content (address = hash): idempotent.
        check_buffer(program_id, k, buf, vlt.address(), Some(nonce))?;
        return Ok(());
    }
    let b = [bump];
    if rec {
        create_pda(
            owner,
            buf,
            k.len,
            program_id,
            &[Seed::from(k.seed), Seed::from(vlt.address().as_ref()), Seed::from(&n), Seed::from(&hash), Seed::from(payer), Seed::from(&b)],
        )?;
    } else {
        create_pda(
            owner,
            buf,
            k.len,
            program_id,
            &[Seed::from(k.seed), Seed::from(vlt.address().as_ref()), Seed::from(&n), Seed::from(&hash), Seed::from(&b)],
        )?;
    }
    let mut d = buf.try_borrow_mut()?;
    state::put(&mut d, 0, &[k.disc, VERSION, bump])?;
    if k.disc == DISC_PQREC {
        state::put(&mut d, pqrec::PAYER, owner.address().as_ref())?;
    }
    state::put(&mut d, pqsig::VAULT, vlt.address().as_ref())?;
    state::put(&mut d, pqsig::NONCE, &n)?;
    state::put(&mut d, pqsig::HEAD_HASH, &hash)?;
    state::put(&mut d, pqsig::HEAD_LEN, &(head.len() as u16).to_le_bytes())?;
    state::put(&mut d, pqsig::HEAD, head)?;
    Ok(())
}

/// [owner s,w][vault][buffer w] — data: empty.
/// Only a STALE buffer (nonce < vault nonce): the buffer of an action in
/// progress can never be removed.
pub fn close_pq_buffer(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    Reader::new(data).finish()?;
    require_signer(owner)?;
    require_writable(owner)?;
    require_writable(buf)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address()])?;
    let v = load_vault(program_id, vlt, owner)?;
    let buf_nonce = check_buffer(program_id, SIG, buf, vlt.address(), None)?;
    if buf_nonce >= v.nonce {
        return Err(VaultError::BufferInUse.into());
    }
    close_buffer(buf, owner)
}

/// Verifies an XMSS signature whose head is in `buf` (buffer of THIS vault
/// and THIS nonce) and whose tail is in `tail`. Returns the authenticated leaf.
#[allow(clippy::too_many_arguments)]
pub(super) fn verify_buffered(
    program_id: &Address,
    k: Kind,
    buf: &AccountView,
    vault_addr: &Address,
    nonce: u64,
    key: &[u8; PQ_PUBLIC_KEY_LEN],
    digest: &[u8; 32],
    tail: &[u8],
) -> Result<u32, ProgramError> {
    check_buffer(program_id, k, buf, vault_addr, Some(nonce))?;
    // Full signature = head (buffer, immutable) ‖ tail (this instruction).
    let d = buf.try_borrow()?;
    let head_len = state::u16_at(&d, pqsig::HEAD_LEN)? as usize;
    if head_len.checked_add(tail.len()) != Some(PQ_SIGNATURE_LEN) {
        return Err(VaultError::InvalidPqSignature.into());
    }
    let mut full = [0u8; PQ_SIGNATURE_LEN];
    let (a, b) = full.split_at_mut(head_len);
    a.copy_from_slice(state::slice(&d, pqsig::HEAD, head_len)?);
    b.copy_from_slice(tail);
    let sig = Signature::ref_from_bytes(&full).map_err(|_| VaultError::InvalidPqSignature)?;
    let key = VerifyingKey::ref_from_bytes(key).map_err(|_| VaultError::WrongAccountType)?;
    key.verify(digest, sig).map_err(|_| VaultError::InvalidPqSignature)?;
    Ok(sig.leaf()) // authenticated by the verification above
}

/// Verifies the dual signature and consumes the leaf and the nonce.
/// Moves NO lamports: the caller closes the buffer last, after
/// any CPIs (a direct movement before a CPI unbalances the instruction).
#[allow(clippy::too_many_arguments)]
pub(super) fn authorize(
    program_id: &Address,
    owner: &mut AccountView,
    vlt: &mut AccountView,
    buf: &mut AccountView,
    action: u8,
    h: &Header,
    params: &[u8],
    tail: &[u8],
    allow_reserve: bool,
) -> Result<VaultView, ProgramError> {
    require_signer(owner)?; // Ed25519 signature verified by the runtime
    require_writable(owner)?;
    require_writable(vlt)?;
    require_writable(buf)?;
    let v = load_vault(program_id, vlt, owner)?;
    if h.nonce != v.nonce {
        return Err(VaultError::BadNonce.into());
    }
    if Clock::get()?.slot > h.expiry_slot {
        return Err(VaultError::Expired.into());
    }
    let digest = message::digest(
        &addr_bytes(program_id),
        &addr_bytes(vlt.address()),
        action,
        h.nonce,
        h.expiry_slot,
        h.max_fee_bps,
        params,
    );
    let leaf = verify_buffered(program_id, SIG, buf, vlt.address(), v.nonce, &v.pq_key, &digest, tail)?;
    if leaf < v.next_leaf {
        return Err(VaultError::LeafAlreadyUsed.into());
    }
    if !allow_reserve && leaf > LAST_ORDINARY_LEAF {
        return Err(VaultError::RotationRequired.into());
    }

    // State advanced BEFORE any fund movement.
    let next_leaf = leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let next_nonce = v.nonce.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::NEXT_LEAF, &next_leaf.to_le_bytes())?;
        state::put(&mut d, vault::NONCE, &next_nonce.to_le_bytes())?;
    }
    Ok(v)
}

/// Withdrawal fee: under the hard-coded cap AND under the signed max.
fn withdraw_fee_bps(cfg_bps: u16, h: &Header) -> Result<u16, VaultError> {
    if cfg_bps > MAX_WITHDRAW_FEE_BPS {
        return Err(VaultError::FeeAboveCap);
    }
    if cfg_bps > h.max_fee_bps {
        return Err(VaultError::FeeAboveUserMax);
    }
    Ok(cfg_bps)
}

/// Payout: destination receives amount − fee, treasury receives the fee.
fn pay_out(vlt: &mut AccountView, dest: &mut AccountView, tre: &mut AccountView, amount: u64, bps: u16) -> ProgramResult {
    let floor = rent_minimum(vault::LEN)?;
    let left = vlt.lamports().checked_sub(amount).ok_or(VaultError::BelowRentExemption)?;
    if left < floor {
        return Err(VaultError::BelowRentExemption.into());
    }
    let fee = fee_of(amount, bps)?;
    let net = amount.checked_sub(fee).ok_or(VaultError::ArithmeticOverflow)?;
    move_lamports(vlt, dest, net)?;
    move_lamports(vlt, tre, fee)?;
    Ok(())
}

/// [owner s,w][vault w][buffer w][destination w][config][treasury w]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | amount u64 | destination 32 | signature tail
pub fn withdraw(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, dest, cfg, tre] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::WITHDRAW_PARAMS_LEN)?;
    let tail = r.rest();
    let amount = u64::from_le_bytes(state::bytes(params, 0)?);
    if state::slice(params, 8, 32)? != dest.address().as_ref() {
        return Err(VaultError::WrongDestination.into());
    }
    if amount == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    require_writable(dest)?;
    require_writable(tre)?;
    // owner == destination is allowed (withdrawal to one's own wallet).
    require_distinct(&[owner.address(), vlt.address(), buf.address(), cfg.address(), tre.address()])?;
    require_distinct(&[dest.address(), vlt.address(), buf.address(), cfg.address(), tre.address()])?;
    let c = load_config(program_id, cfg)?;
    check_treasury(program_id, tre, &c)?;
    let bps = withdraw_fee_bps(c.withdraw_fee_bps, &h)?;

    authorize(program_id, owner, vlt, buf, ACTION_WITHDRAW, &h, params, tail, false)?;
    pay_out(vlt, dest, tre, amount, bps)?;
    close_buffer(buf, owner)
}

/// [owner s,w][vault w][old key buffer w][new key buffer w]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | new key 41 |
///        old tail length u16 | old tail | new tail
/// BOTH keys sign the same message: the old one authorizes, the new one
/// proves it works. Its proof leaf is consumed.
pub fn rotate_key(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, buf_new] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::ROTATE_PARAMS_LEN)?;
    let old_tail_len = r.u16()? as usize;
    let old_tail = r.take(old_tail_len)?;
    let new_tail = r.rest();
    let new_key: [u8; PQ_PUBLIC_KEY_LEN] = params.try_into().map_err(|_| VaultError::InvalidInstruction)?;
    require_writable(buf_new)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address(), buf_new.address()])?;

    // The 8-leaf reserve is usable only for rotation.
    let v = authorize(program_id, owner, vlt, buf, ACTION_ROTATE, &h, params, old_tail, true)?;
    // A pending recovery already fixes the key for the next index: cancel it first.
    if v.pending {
        return Err(VaultError::RecoveryPending.into());
    }
    if new_key == v.rec_key {
        return Err(VaultError::SameKey.into());
    }
    // Same key = leaf counter reset to 0 on an already-used tree.
    if new_key == v.pq_key {
        return Err(VaultError::SameKey.into());
    }
    let digest = message::digest(
        &addr_bytes(program_id),
        &addr_bytes(vlt.address()),
        ACTION_ROTATE,
        h.nonce,
        h.expiry_slot,
        h.max_fee_bps,
        params,
    );
    let proof_leaf = verify_buffered(program_id, SIG, buf_new, vlt.address(), h.nonce, &new_key, &digest, new_tail)?;
    if proof_leaf > LAST_ORDINARY_LEAF {
        return Err(VaultError::RotationRequired.into());
    }
    // A cancelled recovery request may have published a leaf of THIS key.
    if new_key == v.next_key_min_key && proof_leaf < v.next_key_min_leaf {
        return Err(VaultError::LeafAlreadyUsed.into());
    }
    let next_leaf = proof_leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let key_index = v.key_index.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::PQ_KEY, &new_key)?;
        state::put(&mut d, vault::NEXT_LEAF, &next_leaf.to_le_bytes())?;
        state::put(&mut d, vault::KEY_INDEX, &key_index.to_le_bytes())?;
        // New next index: no leaf of its key has been published yet.
        state::put(&mut d, vault::NEXT_KEY_MIN_LEAF, &0u32.to_le_bytes())?;
        state::put(&mut d, vault::NEXT_KEY_MIN_KEY, &[0u8; PQ_PUBLIC_KEY_LEN])?;
    }
    close_buffer(buf, owner)?;
    close_buffer(buf_new, owner)
}

/// [owner s,w][vault w][buffer w][destination w][config][treasury w]
/// data: nonce u64 | expiry u64 | max_fee_bps u16 | destination 32 | signature tail
/// Sends the whole balance above rent; the vault becomes a tombstone.
pub fn close_vault(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, dest, cfg, tre] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::CLOSE_PARAMS_LEN)?;
    let tail = r.rest();
    if params != dest.address().as_ref() {
        return Err(VaultError::WrongDestination.into());
    }
    require_writable(dest)?;
    require_writable(tre)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address(), cfg.address(), tre.address()])?;
    require_distinct(&[dest.address(), vlt.address(), buf.address(), cfg.address(), tre.address()])?;
    let c = load_config(program_id, cfg)?;
    check_treasury(program_id, tre, &c)?;
    let bps = withdraw_fee_bps(c.withdraw_fee_bps, &h)?;

    let v = authorize(program_id, owner, vlt, buf, ACTION_CLOSE, &h, params, tail, false)?;
    if v.stake_mask != 0 {
        return Err(VaultError::StakeActive.into());
    }
    let amount = vlt
        .lamports()
        .checked_sub(rent_minimum(vault::LEN)?)
        .ok_or(VaultError::BelowRentExemption)?;
    pay_out(vlt, dest, tre, amount, bps)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::STATUS, &[vault::STATUS_CLOSED])?;
    }
    close_buffer(buf, owner)
}
