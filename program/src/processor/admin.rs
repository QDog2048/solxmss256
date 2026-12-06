//! Admin powers, deliberately limited: set the
//! fees UNDER the hard-coded caps, and drain the treasury to the address
//! fixed at initialization. No power over vaults.
use super::accounts::{addr_bytes, check_treasury, load_config};
use crate::consts::*;
use crate::error::VaultError;
use crate::state::{self, DISC_CONFIG, DISC_TREASURY, VERSION, config, treasury};
use crate::util::*;
use pinocchio::{AccountView, Address, ProgramResult, cpi::Seed};

fn check_fees(create_fee: u64, commission_bps: u16, withdraw_fee_bps: u16) -> Result<(), VaultError> {
    if create_fee > MAX_CREATE_FEE_LAMPORTS
        || commission_bps > MAX_COMMISSION_BPS
        || withdraw_fee_bps > MAX_WITHDRAW_FEE_BPS
    {
        return Err(VaultError::FeeAboveCap);
    }
    Ok(())
}

/// Reads the upgrade authority from the upgradeable loader's ProgramData account.
/// Layout: [u32 = 3][u64 slot][u8 option][32 authority].
fn require_upgrade_authority(program_id: &Address, program_data: &AccountView, authority: &AccountView) -> ProgramResult {
    let loader = Address::new_from_array(BPF_LOADER_UPGRADEABLE);
    require_owned_by(program_data, &loader)?;
    let (expected, _) = Address::find_program_address(&[program_id.as_ref()], &loader);
    if program_data.address() != &expected {
        return Err(VaultError::WrongAddress.into());
    }
    let d = program_data.try_borrow()?;
    if state::u32_at(&d, 0)? != 3 || state::u8_at(&d, 12)? != 1 {
        return Err(VaultError::NotUpgradeAuthority.into());
    }
    if state::slice(&d, 13, 32)? != authority.address().as_ref() {
        return Err(VaultError::NotUpgradeAuthority.into());
    }
    Ok(())
}

/// [payer s,w][upgrade authority s][config w][treasury w][program_data][system]
/// data: admin 32 | treasury destination 32 | creation u64 | commission u16 | withdrawal u16 | deposit cap u64
pub fn init_config(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [payer, authority, cfg, tre, program_data, system] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let admin: [u8; 32] = r.array()?;
    let destination: [u8; 32] = r.array()?;
    let create_fee = r.u64()?;
    let commission = r.u16()?;
    let withdraw_fee = r.u16()?;
    let deposit_cap = r.u64()?;
    r.finish()?;

    require_signer(payer)?;
    require_signer(authority)?;
    require_writable(payer)?;
    require_writable(cfg)?;
    require_writable(tre)?;
    require_system_program(system)?;
    require_distinct(&[payer.address(), cfg.address(), tre.address()])?;
    require_upgrade_authority(program_id, program_data, authority)?;
    check_fees(create_fee, commission, withdraw_fee)?;

    let cfg_bump = find_pda(cfg, &[SEED_CONFIG], program_id)?;
    let tre_bump = find_pda(tre, &[SEED_TREASURY], program_id)?;
    // An account already ours = already initialized (create_pda also rejects it).
    if cfg.owned_by(program_id) || tre.owned_by(program_id) {
        return Err(VaultError::AlreadyInitialized.into());
    }

    let b = [cfg_bump];
    create_pda(payer, cfg, config::LEN, program_id, &[Seed::from(SEED_CONFIG), Seed::from(&b)])?;
    let b = [tre_bump];
    create_pda(payer, tre, treasury::LEN, program_id, &[Seed::from(SEED_TREASURY), Seed::from(&b)])?;

    {
        let mut d = cfg.try_borrow_mut()?;
        state::put(&mut d, 0, &[DISC_CONFIG, VERSION, cfg_bump, tre_bump])?;
        state::put(&mut d, config::ADMIN, &admin)?;
        state::put(&mut d, config::TREASURY_DESTINATION, &destination)?;
        state::put(&mut d, config::CREATE_FEE, &create_fee.to_le_bytes())?;
        state::put(&mut d, config::COMMISSION_BPS, &commission.to_le_bytes())?;
        state::put(&mut d, config::WITHDRAW_FEE_BPS, &withdraw_fee.to_le_bytes())?;
        state::put(&mut d, config::DEPOSIT_CAP, &deposit_cap.to_le_bytes())?;
    }
    let mut d = tre.try_borrow_mut()?;
    state::put(&mut d, 0, &[DISC_TREASURY, VERSION, tre_bump])?;
    Ok(())
}

/// [admin s][config w] — data: creation u64 | commission u16 | withdrawal u16
pub fn set_fees(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [admin, cfg] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let create_fee = r.u64()?;
    let commission = r.u16()?;
    let withdraw_fee = r.u16()?;
    r.finish()?;

    require_signer(admin)?;
    require_writable(cfg)?;
    let c = load_config(program_id, cfg)?;
    if addr_bytes(admin.address()) != c.admin {
        return Err(VaultError::NotAdmin.into());
    }
    check_fees(create_fee, commission, withdraw_fee)?;

    let mut d = cfg.try_borrow_mut()?;
    state::put(&mut d, config::CREATE_FEE, &create_fee.to_le_bytes())?;
    state::put(&mut d, config::COMMISSION_BPS, &commission.to_le_bytes())?;
    state::put(&mut d, config::WITHDRAW_FEE_BPS, &withdraw_fee.to_le_bytes())?;
    Ok(())
}

/// [admin s][config w] — data: per-vault deposit cap u64.
/// Touches no funds: it only applies to subsequent deposits. u64::MAX = unlimited.
pub fn set_deposit_cap(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [admin, cfg] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let cap = r.u64()?;
    r.finish()?;

    require_signer(admin)?;
    require_writable(cfg)?;
    let c = load_config(program_id, cfg)?;
    if addr_bytes(admin.address()) != c.admin {
        return Err(VaultError::NotAdmin.into());
    }
    let mut d = cfg.try_borrow_mut()?;
    state::put(&mut d, config::DEPOSIT_CAP, &cap.to_le_bytes())?;
    Ok(())
}

/// [admin s][config][treasury w][destination w] — data: amount u64
/// The destination is the one fixed in the config, never a free argument.
pub fn withdraw_treasury(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [admin, cfg, tre, dest] = accounts else {
        return Err(VaultError::InvalidInstruction.into());
    };
    let mut r = Reader::new(data);
    let amount = r.u64()?;
    r.finish()?;

    require_signer(admin)?;
    require_writable(tre)?;
    require_writable(dest)?;
    let c = load_config(program_id, cfg)?;
    if addr_bytes(admin.address()) != c.admin {
        return Err(VaultError::NotAdmin.into());
    }
    check_treasury(program_id, tre, &c)?;
    if addr_bytes(dest.address()) != c.treasury_destination {
        return Err(VaultError::WrongDestination.into());
    }
    require_distinct(&[cfg.address(), tre.address(), dest.address()])?;
    if amount == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    let floor = rent_minimum(treasury::LEN)?;
    let left = tre.lamports().checked_sub(amount).ok_or(VaultError::BelowRentExemption)?;
    if left < floor {
        return Err(VaultError::BelowRentExemption.into());
    }
    move_lamports(tre, dest, amount)?;
    Ok(())
}
