//! Vault creation and deposit. No PQ signature here: nothing leaves the vault.
use super::accounts::{addr_bytes, check_treasury, load_config, read_vault};
use super::pq::{SIG, close_buffer, verify_buffered};
use crate::message::{self, ACTION_CREATE};
use crate::consts::*;
use crate::error::VaultError;
use crate::state::{self, DISC_VAULT, VERSION, vault};
use crate::util::*;
use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::Seed,
    sysvars::{Sysvar, clock::Clock},
};
use pinocchio_system::instructions::Transfer;

/// [owner s,w][vault w][buffer w][config][treasury w][system]
/// data: vault_id u64 | PQ public key 41 | max creation fee u64 | expiry u64 | proof tail
/// The key must sign the creation message (proof of possession):
/// an unusable key cannot be registered. Its leaf is consumed.
pub fn create_vault(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, cfg, tre, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let vault_id = r.u64()?;
    let pq_key: [u8; PQ_PUBLIC_KEY_LEN] = r.array()?;
    let max_create_fee = r.u64()?;
    let expiry_slot = r.u64()?;
    let tail = r.rest();

    require_signer(owner)?;
    require_writable(owner)?;
    require_writable(vlt)?;
    require_writable(tre)?;
    require_writable(buf)?;
    require_system_program(system)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address(), cfg.address(), tre.address()])?;

    let c = load_config(program_id, cfg)?;
    check_treasury(program_id, tre, &c)?;
    // Fee: under the hard-coded cap AND under the maximum accepted by the user.
    if c.create_fee > MAX_CREATE_FEE_LAMPORTS {
        return Err(VaultError::FeeAboveCap.into());
    }
    if c.create_fee > max_create_fee {
        return Err(VaultError::FeeAboveUserMax.into());
    }

    let id = vault_id.to_le_bytes();
    let bump = find_pda(vlt, &[SEED_VAULT, owner.address().as_ref(), &id], program_id)?;
    // An existing vault, even closed (tombstone), is never recreated.
    if vlt.owned_by(program_id) {
        return Err(VaultError::AlreadyInitialized.into());
    }

    // Key proof of possession (nonce 0, CREATE action).
    let slot = Clock::get()?.slot;
    if slot > expiry_slot {
        return Err(VaultError::Expired.into());
    }
    let digest = message::digest(
        &addr_bytes(program_id),
        &addr_bytes(vlt.address()),
        ACTION_CREATE,
        0,
        expiry_slot,
        0,
        &pq_key,
    );
    let proof_leaf = verify_buffered(program_id, SIG, buf, vlt.address(), 0, &pq_key, &digest, tail)?;
    if proof_leaf > LAST_ORDINARY_LEAF {
        return Err(VaultError::RotationRequired.into());
    }
    let next_leaf = proof_leaf.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    // All checks are done. Effects: CPIs first, then closing the
    // buffer (direct lamport movement) last, with no CPI after it.

    let b = [bump];
    create_pda(
        owner,
        vlt,
        vault::LEN,
        program_id,
        &[Seed::from(SEED_VAULT), Seed::from(owner.address().as_ref()), Seed::from(&id), Seed::from(&b)],
    )?;

    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, 0, &[DISC_VAULT, VERSION, bump, vault::STATUS_OPEN])?;
        state::put(&mut d, vault::OWNER, owner.address().as_ref())?;
        state::put(&mut d, vault::AUTHORITY, owner.address().as_ref())?;
        state::put(&mut d, vault::VAULT_ID, &id)?;
        state::put(&mut d, vault::PQ_KEY, &pq_key)?;
        state::put(&mut d, vault::NEXT_LEAF, &next_leaf.to_le_bytes())?;
        // Every other field starts at 0 (fresh, zeroed account).
        state::put(&mut d, vault::CREATED_SLOT, &slot.to_le_bytes())?;
    }

    if c.create_fee > 0 {
        Transfer { from: owner, to: tre, lamports: c.create_fee }.invoke()?;
    }
    close_buffer(buf, owner)
}

/// Anyone can deposit; a closed vault refuses.
/// [depositor s,w][vault w][config][system] — data: amount u64
/// Per-vault cap: balance above rent + staked principal + deposit ≤ config cap.
/// A direct SOL transfer to the vault remains possible (Solana cannot block it): the
/// cap protects the normal path, not someone who bypasses it with their own money.
pub fn deposit(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [from, vlt, cfg, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let amount = r.u64()?;
    r.finish()?;

    require_signer(from)?;
    require_writable(from)?;
    require_writable(vlt)?;
    require_system_program(system)?;
    require_distinct(&[from.address(), vlt.address()])?;
    if amount == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    let v = read_vault(program_id, vlt)?;
    if v.status != vault::STATUS_OPEN {
        return Err(VaultError::VaultClosed.into());
    }
    let c = load_config(program_id, cfg)?;
    let staked = {
        let d = vlt.try_borrow()?;
        let mut sum: u64 = 0;
        for i in 0..MAX_STAKE_ACCOUNTS as usize {
            if v.stake_mask & (1 << i) != 0 {
                sum = sum
                    .checked_add(state::u64_at(&d, vault::PRINCIPALS + 8 * i)?)
                    .ok_or(VaultError::ArithmeticOverflow)?;
            }
        }
        sum
    };
    let free = vlt.lamports().saturating_sub(rent_minimum(vault::LEN)?);
    let after = free
        .checked_add(staked)
        .and_then(|x| x.checked_add(amount))
        .ok_or(VaultError::ArithmeticOverflow)?;
    if after > c.deposit_cap {
        return Err(VaultError::DepositAboveCap.into());
    }
    Transfer { from, to: vlt, lamports: amount }.invoke()
}
