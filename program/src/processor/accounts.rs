//! Validated loading of program accounts: owner, discriminator, version,
//! length, then the PDA address recomputed with the stored bump.
use crate::consts::{PQ_PUBLIC_KEY_LEN, SEED_CONFIG, SEED_TREASURY, SEED_VAULT};
use crate::error::VaultError;
use crate::state::{self, DISC_CONFIG, DISC_TREASURY, DISC_VAULT, config, treasury, vault};
use crate::util::{require_owned_by, require_pda};
use pinocchio::{AccountView, Address, error::ProgramError};

pub fn addr_bytes(a: &Address) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(a.as_ref());
    out
}

pub struct ConfigView {
    pub treasury_bump: u8,
    pub admin: [u8; 32],
    pub treasury_destination: [u8; 32],
    pub create_fee: u64,
    #[allow(dead_code)]
    pub commission_bps: u16,
    pub withdraw_fee_bps: u16,
    pub deposit_cap: u64,
}

pub fn load_config(program_id: &Address, a: &AccountView) -> Result<ConfigView, ProgramError> {
    require_owned_by(a, program_id)?;
    let d = a.try_borrow()?;
    state::check_header(&d, DISC_CONFIG, config::LEN)?;
    let bump = state::u8_at(&d, config::BUMP)?;
    require_pda(a, &[SEED_CONFIG, &[bump]], program_id)?;
    Ok(ConfigView {
        treasury_bump: state::u8_at(&d, config::TREASURY_BUMP)?,
        admin: state::bytes(&d, config::ADMIN)?,
        treasury_destination: state::bytes(&d, config::TREASURY_DESTINATION)?,
        create_fee: state::u64_at(&d, config::CREATE_FEE)?,
        commission_bps: state::u16_at(&d, config::COMMISSION_BPS)?,
        withdraw_fee_bps: state::u16_at(&d, config::WITHDRAW_FEE_BPS)?,
        deposit_cap: state::u64_at(&d, config::DEPOSIT_CAP)?,
    })
}

pub fn check_treasury(program_id: &Address, a: &AccountView, cfg: &ConfigView) -> Result<(), ProgramError> {
    require_owned_by(a, program_id)?;
    let d = a.try_borrow()?;
    state::check_header(&d, DISC_TREASURY, treasury::LEN)?;
    if state::u8_at(&d, treasury::BUMP)? != cfg.treasury_bump {
        return Err(VaultError::WrongAccountType.into());
    }
    require_pda(a, &[SEED_TREASURY, &[cfg.treasury_bump]], program_id)?;
    Ok(())
}

pub struct VaultView {
    pub bump: u8,
    pub vault_id: [u8; 8],
    pub status: u8,
    /// Original wallet, fixed in the vault address (program signer seeds).
    pub owner: [u8; 32],
    /// Wallet that currently signs (changes only through a completed recovery).
    pub authority: [u8; 32],
    pub pq_key: [u8; PQ_PUBLIC_KEY_LEN],
    pub next_leaf: u32,
    pub key_index: u32,
    pub nonce: u64,
    pub stake_mask: u8,
    pub rec_set: bool,
    pub rec_key: [u8; PQ_PUBLIC_KEY_LEN],
    pub rec_key_index: u32,
    pub rec_next_leaf: u32,
    pub next_key_min_leaf: u32,
    pub next_key_min_key: [u8; PQ_PUBLIC_KEY_LEN],
    pub pending: bool,
}

/// Loads a vault and checks that `owner` is its current signing wallet (AUTHORITY).
pub fn load_vault(program_id: &Address, a: &AccountView, owner: &AccountView) -> Result<VaultView, ProgramError> {
    let v = read_vault(program_id, a)?;
    if owner.address().as_ref() != v.authority.as_slice() {
        return Err(VaultError::NotVaultOwner.into());
    }
    Ok(v)
}

/// Loads a vault without an owner check (deposit by a third party).
pub fn read_vault(program_id: &Address, a: &AccountView) -> Result<VaultView, ProgramError> {
    require_owned_by(a, program_id)?;
    let d = a.try_borrow()?;
    state::check_header(&d, DISC_VAULT, vault::LEN)?;
    let bump = state::u8_at(&d, vault::BUMP)?;
    let owner_bytes: [u8; 32] = state::bytes(&d, vault::OWNER)?;
    let id: [u8; 8] = state::bytes(&d, vault::VAULT_ID)?;
    require_pda(a, &[SEED_VAULT, &owner_bytes, &id, &[bump]], program_id)?;
    Ok(VaultView {
        bump,
        vault_id: id,
        status: state::u8_at(&d, vault::STATUS)?,
        owner: owner_bytes,
        authority: state::bytes(&d, vault::AUTHORITY)?,
        pq_key: state::bytes(&d, vault::PQ_KEY)?,
        next_leaf: state::u32_at(&d, vault::NEXT_LEAF)?,
        key_index: state::u32_at(&d, vault::KEY_INDEX)?,
        nonce: state::u64_at(&d, vault::NONCE)?,
        stake_mask: state::u8_at(&d, vault::STAKE_MASK)?,
        rec_set: state::u8_at(&d, vault::REC_SET)? == 1,
        rec_key: state::bytes(&d, vault::REC_KEY)?,
        rec_key_index: state::u32_at(&d, vault::REC_KEY_INDEX)?,
        rec_next_leaf: state::u32_at(&d, vault::REC_NEXT_LEAF)?,
        next_key_min_leaf: state::u32_at(&d, vault::NEXT_KEY_MIN_LEAF)?,
        next_key_min_key: state::bytes(&d, vault::NEXT_KEY_MIN_KEY)?,
        pending: state::u8_at(&d, vault::PENDING)? == 1,
    })
}
