//! Instruction dispatch. Format: [tag u8][fixed-size arguments…].
use crate::error::VaultError;
use pinocchio::{AccountView, Address, ProgramResult};

mod accounts;
mod admin;
mod pq;
mod recovery;
mod stake;
mod vault;

pub mod tag {
    pub const INIT_CONFIG: u8 = 0;
    pub const SET_FEES: u8 = 1;
    pub const WITHDRAW_TREASURY: u8 = 2;
    pub const CREATE_VAULT: u8 = 3;
    pub const DEPOSIT: u8 = 4;
    pub const WRITE_PQ_SIG: u8 = 5;
    pub const CLOSE_PQ_BUFFER: u8 = 6;
    pub const WITHDRAW: u8 = 7;
    pub const ROTATE_KEY: u8 = 8;
    pub const CLOSE_VAULT: u8 = 9;
    pub const WRITE_PQ_SIG_NEW: u8 = 10;
    pub const STAKE: u8 = 11;
    pub const DEACTIVATE: u8 = 12;
    pub const RECLAIM_STAKE: u8 = 13;
    pub const SET_DEPOSIT_CAP: u8 = 14;
    pub const SET_RECOVERY: u8 = 15;
    pub const START_RECOVERY: u8 = 16;
    pub const WRITE_PQ_REC: u8 = 17;
    pub const CANCEL_RECOVERY: u8 = 18;
    pub const FINISH_RECOVERY: u8 = 19;
    pub const CLOSE_PQ_REC: u8 = 20;
}

pub fn process(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let (&t, rest) = data.split_first().ok_or(VaultError::InvalidInstruction)?;
    match t {
        tag::INIT_CONFIG => admin::init_config(program_id, accounts, rest),
        tag::SET_FEES => admin::set_fees(program_id, accounts, rest),
        tag::WITHDRAW_TREASURY => admin::withdraw_treasury(program_id, accounts, rest),
        tag::CREATE_VAULT => vault::create_vault(program_id, accounts, rest),
        tag::DEPOSIT => vault::deposit(program_id, accounts, rest),
        tag::WRITE_PQ_SIG => pq::write_pq_sig(program_id, accounts, rest),
        tag::CLOSE_PQ_BUFFER => pq::close_pq_buffer(program_id, accounts, rest),
        tag::WITHDRAW => pq::withdraw(program_id, accounts, rest),
        tag::ROTATE_KEY => pq::rotate_key(program_id, accounts, rest),
        tag::CLOSE_VAULT => pq::close_vault(program_id, accounts, rest),
        tag::WRITE_PQ_SIG_NEW => pq::write_pq_sig_new(program_id, accounts, rest),
        tag::STAKE => stake::stake(program_id, accounts, rest),
        tag::DEACTIVATE => stake::deactivate(program_id, accounts, rest),
        tag::RECLAIM_STAKE => stake::reclaim_stake(program_id, accounts, rest),
        tag::SET_DEPOSIT_CAP => admin::set_deposit_cap(program_id, accounts, rest),
        tag::SET_RECOVERY => recovery::set_recovery(program_id, accounts, rest),
        tag::START_RECOVERY => recovery::start_recovery(program_id, accounts, rest),
        tag::WRITE_PQ_REC => recovery::write_pq_rec(program_id, accounts, rest),
        tag::CANCEL_RECOVERY => recovery::cancel_recovery(program_id, accounts, rest),
        tag::FINISH_RECOVERY => recovery::finish_recovery(program_id, accounts, rest),
        tag::CLOSE_PQ_REC => recovery::close_pq_rec(program_id, accounts, rest),
        _ => Err(VaultError::InvalidInstruction.into()),
    }
}
