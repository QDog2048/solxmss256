//! Native staking. Stake accounts are PDAs
//! `["stake", vault, generation u32]` (fresh generation on every stake) whose staker AND withdrawer authorities are the
//! vault itself, with no lockup or custodian: only this program can manage them.
//!
//! Stake program v5 format (no sysvar accounts), checked against the
//! binary deployed on mainnet and devnet (tests/stake_probe.rs).
//!
//! VM rule followed everywhere: no direct lamport movement right
//! before a CPI, except between two accounts passed to that CPI.
use super::accounts::{VaultView, check_treasury, load_config, read_vault};
use super::pq::{Header, authorize, close_buffer, read_header};
use crate::consts::*;
use crate::error::VaultError;
use crate::message::{self, ACTION_DEACTIVATE, ACTION_STAKE};
use crate::state::{self, vault};
use crate::util::*;
use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::{Seed, Signer, invoke_signed},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
};

const IX_INITIALIZE: u32 = 0;
const IX_DELEGATE: u32 = 2;
const IX_WITHDRAW: u32 = 4;
const IX_DEACTIVATE: u32 = 5;

fn stake_program() -> Address {
    Address::new_from_array(STAKE_PROGRAM)
}

fn require_stake_program(a: &AccountView) -> Result<(), VaultError> {
    if a.address() == &stake_program() { Ok(()) } else { Err(VaultError::WrongAddress) }
}

fn slot_bit(index: u8) -> Result<u8, VaultError> {
    if index >= MAX_STAKE_ACCOUNTS {
        return Err(VaultError::InvalidInstruction);
    }
    Ok(1u8 << index)
}

fn slot_gen(vlt: &AccountView, index: u8) -> Result<[u8; 4], ProgramError> {
    let d = vlt.try_borrow()?;
    Ok(state::u32_at(&d, vault::GENS + 4 * index as usize)?.to_le_bytes())
}

/// Signs on behalf of the vault: ["vault", owner, vault_id, bump].
fn with_vault_signer<R>(v: &VaultView, f: impl FnOnce(&[Signer]) -> R) -> R {
    let b = [v.bump];
    let seeds = [Seed::from(SEED_VAULT), Seed::from(&v.owner), Seed::from(&v.vault_id), Seed::from(&b)];
    f(&[Signer::from(&seeds)])
}

/// Signed header, slot and amount for `stake`.
/// [owner s,w][vault w][buffer w][stake account w][vote][config][stake program][system]
/// data: header | index u8 | amount u64 | vote 32 | signature tail
/// Signed `max_fee_bps` = maximum accepted commission on rewards.
pub fn stake(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, stk, vote, cfg, stake_prog, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h: Header = read_header(&mut r)?;
    let params = r.take(message::STAKE_PARAMS_LEN)?;
    let tail = r.rest();
    let index = state::u8_at(params, 0)?;
    let amount = state::u64_at(params, 1)?;
    if state::slice(params, 9, 32)? != vote.address().as_ref() {
        return Err(VaultError::WrongAddress.into());
    }
    let bit = slot_bit(index)?;
    if amount == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    require_writable(stk)?;
    require_stake_program(stake_prog)?;
    require_system_program(system)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address(), stk.address(), vote.address(), cfg.address()])?;

    // Commission locked for this account: under the cap AND under the signed max.
    let c = load_config(program_id, cfg)?;
    if c.commission_bps > MAX_COMMISSION_BPS {
        return Err(VaultError::FeeAboveCap.into());
    }
    if c.commission_bps > h.max_fee_bps {
        return Err(VaultError::FeeAboveUserMax.into());
    }

    let v = authorize(program_id, owner, vlt, buf, ACTION_STAKE, &h, params, tail, false)?;
    if v.status != vault::STATUS_OPEN {
        return Err(VaultError::VaultClosed.into());
    }
    if v.stake_mask & bit != 0 {
        return Err(VaultError::StakeSlotUsed.into());
    }
    // Fresh address: an already-used (and possibly squatted) address is never reused.
    let gen_n = {
        let d = vlt.try_borrow()?;
        state::u32_at(&d, vault::NEXT_GEN)?
    };
    let next_gen = gen_n.checked_add(1).ok_or(VaultError::ArithmeticOverflow)?;
    let generation = gen_n.to_le_bytes();
    let bump = find_pda(stk, &[SEED_STAKE, vlt.address().as_ref(), &generation], program_id)?;
    let left = vlt.lamports().checked_sub(amount).ok_or(VaultError::BelowRentExemption)?;
    if left < rent_minimum(vault::LEN)? {
        return Err(VaultError::BelowRentExemption.into());
    }

    // 1. Stake account (rent paid by the owner), even if it was pre-funded.
    let b = [bump];
    create_pda(
        owner,
        stk,
        STAKE_ACCOUNT_LEN,
        &stake_program(),
        &[Seed::from(SEED_STAKE), Seed::from(vlt.address().as_ref()), Seed::from(&generation), Seed::from(&b)],
    )?;

    // 2. Initialize: staker = withdrawer = vault; zero lockup, no custodian.
    let mut init = [0u8; 4 + 32 + 32 + 8 + 8 + 32];
    state::put(&mut init, 0, &IX_INITIALIZE.to_le_bytes())?;
    state::put(&mut init, 4, vlt.address().as_ref())?;
    state::put(&mut init, 36, vlt.address().as_ref())?;
    let sp = stake_program();
    let metas = [InstructionAccount::writable(stk.address())];
    invoke_signed(&InstructionView { program_id: &sp, accounts: &metas, data: &init }, &[&*stk], &[])?;

    // 3. Funds: vault → stake account, then Delegate (BOTH accounts are in this CPI).
    move_lamports(vlt, stk, amount)?;
    let metas = [
        InstructionAccount::writable(stk.address()),
        InstructionAccount::readonly(vote.address()),
        InstructionAccount::writable_signer(vlt.address()),
    ];
    let data = IX_DELEGATE.to_le_bytes();
    with_vault_signer(&v, |s| {
        invoke_signed(&InstructionView { program_id: &sp, accounts: &metas, data: &data }, &[&*stk, &*vote, &*vlt], s)
    })?;

    // 4. Principal recorded (rent included: never counted as reward).
    let principal = stk.lamports();
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::STAKE_MASK, &[v.stake_mask | bit])?;
        state::put(&mut d, vault::PRINCIPALS + 8 * index as usize, &principal.to_le_bytes())?;
        state::put(&mut d, vault::COMMISSIONS + 2 * index as usize, &c.commission_bps.to_le_bytes())?;
        state::put(&mut d, vault::GENS + 4 * index as usize, &generation)?;
        state::put(&mut d, vault::NEXT_GEN, &next_gen.to_le_bytes())?;
    }
    close_buffer(buf, owner)
}

/// [owner s,w][vault w][buffer w][stake account w][stake program]
/// data: header | index u8 | signature tail. PQ-signed: otherwise anyone
/// could cut the yield (griefing).
pub fn deactivate(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [owner, vlt, buf, stk, stake_prog] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let h = read_header(&mut r)?;
    let params = r.take(message::DEACTIVATE_PARAMS_LEN)?;
    let tail = r.rest();
    let index = state::u8_at(params, 0)?;
    let bit = slot_bit(index)?;
    require_writable(stk)?;
    require_stake_program(stake_prog)?;
    require_distinct(&[owner.address(), vlt.address(), buf.address(), stk.address()])?;

    let v = authorize(program_id, owner, vlt, buf, ACTION_DEACTIVATE, &h, params, tail, false)?;
    if v.stake_mask & bit == 0 {
        return Err(VaultError::StakeSlotEmpty.into());
    }
    find_pda(stk, &[SEED_STAKE, vlt.address().as_ref(), &slot_gen(vlt, index)?], program_id)?;
    require_owned_by(stk, &stake_program())?;

    let sp = stake_program();
    let metas = [InstructionAccount::writable(stk.address()), InstructionAccount::writable_signer(vlt.address())];
    let data = IX_DEACTIVATE.to_le_bytes();
    with_vault_signer(&v, |s| {
        invoke_signed(&InstructionView { program_id: &sp, accounts: &metas, data: &data }, &[&*stk, &*vlt], s)
    })?;
    close_buffer(buf, owner)
}

/// [vault w][stake account w][config][treasury w][stake program]
/// data: index u8. PERMISSIONLESS: the whole balance of the inactive stake
/// account goes back to the vault, and only to the vault. Commission on
/// `rewards = reclaimed − principal` (floor 0), at the rate locked at stake time
/// (or the current rate if lower).
pub fn reclaim_stake(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [vlt, stk, cfg, tre, stake_prog] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let index = r.array::<1>()?[0];
    r.finish()?;
    let bit = slot_bit(index)?;
    require_writable(vlt)?;
    require_writable(stk)?;
    require_writable(tre)?;
    require_stake_program(stake_prog)?;
    require_distinct(&[vlt.address(), stk.address(), cfg.address(), tre.address()])?;

    let v = read_vault(program_id, vlt)?;
    if v.stake_mask & bit == 0 {
        return Err(VaultError::StakeSlotEmpty.into());
    }
    find_pda(stk, &[SEED_STAKE, vlt.address().as_ref(), &slot_gen(vlt, index)?], program_id)?;
    require_owned_by(stk, &stake_program())?;
    let c = load_config(program_id, cfg)?;
    check_treasury(program_id, tre, &c)?;
    let snapshot = {
        let d = vlt.try_borrow()?;
        state::u16_at(&d, vault::COMMISSIONS + 2 * index as usize)?
    };
    let principal = {
        let d = vlt.try_borrow()?;
        state::u64_at(&d, vault::PRINCIPALS + 8 * index as usize)?
    };

    // Withdraw the ENTIRE balance to the vault (fails if the stake is not inactive).
    let total = stk.lamports();
    let before = vlt.lamports();
    let sp = stake_program();
    let metas = [
        InstructionAccount::writable(stk.address()),
        InstructionAccount::writable(vlt.address()),
        InstructionAccount::writable_signer(vlt.address()),
    ];
    let mut wd = [0u8; 12];
    state::put(&mut wd, 0, &IX_WITHDRAW.to_le_bytes())?;
    state::put(&mut wd, 4, &total.to_le_bytes())?;
    with_vault_signer(&v, |s| {
        invoke_signed(&InstructionView { program_id: &sp, accounts: &metas, data: &wd }, &[&*stk, &*vlt, &*vlt], s)
    })?;
    let received = vlt.lamports().checked_sub(before).ok_or(VaultError::ArithmeticOverflow)?;
    if received != total {
        return Err(ProgramError::InvalidAccountData);
    }

    let rewards = total.saturating_sub(principal);
    let bps = snapshot.min(c.commission_bps).min(MAX_COMMISSION_BPS);
    let commission = fee_of(rewards, bps)?;
    {
        let mut d = vlt.try_borrow_mut()?;
        state::put(&mut d, vault::STAKE_MASK, &[v.stake_mask & !bit])?;
        state::put(&mut d, vault::PRINCIPALS + 8 * index as usize, &0u64.to_le_bytes())?;
        state::put(&mut d, vault::COMMISSIONS + 2 * index as usize, &0u16.to_le_bytes())?;
        state::put(&mut d, vault::GENS + 4 * index as usize, &0u32.to_le_bytes())?;
    }
    // Direct movement last, with no CPI after it.
    move_lamports(vlt, tre, commission)?;
    Ok(())
}
