//! The post-quantum signed message. The program recomputes it
//! itself from the instruction arguments: it NEVER accepts a
//! client-supplied digest.
use crate::consts::{DOMAIN, GENESIS_HASH, PQ_PUBLIC_KEY_LEN};

/// Signed action labels (equal to the instruction tags).
pub const ACTION_CREATE: u8 = 3;
pub const ACTION_WITHDRAW: u8 = 7;
pub const ACTION_ROTATE: u8 = 8;
pub const ACTION_CLOSE: u8 = 9;
pub const ACTION_STAKE: u8 = 11;
pub const ACTION_DEACTIVATE: u8 = 12;
pub const ACTION_SET_RECOVERY: u8 = 15;
pub const ACTION_START_RECOVERY: u8 = 16;
pub const ACTION_CANCEL_RECOVERY: u8 = 18;

/// Fixed-size parameters per action: no ambiguous encoding is possible.
pub const WITHDRAW_PARAMS_LEN: usize = 8 + 32; // amount, destination
pub const CREATE_PARAMS_LEN: usize = PQ_PUBLIC_KEY_LEN; // registered key
pub const ROTATE_PARAMS_LEN: usize = PQ_PUBLIC_KEY_LEN; // new key
pub const CLOSE_PARAMS_LEN: usize = 32; // destination
pub const STAKE_PARAMS_LEN: usize = 1 + 8 + 32; // stake slot, amount, vote account
pub const DEACTIVATE_PARAMS_LEN: usize = 1; // stake slot
pub const SET_RECOVERY_PARAMS_LEN: usize = PQ_PUBLIC_KEY_LEN; // recovery key (zeros = remove)
pub const START_RECOVERY_PARAMS_LEN: usize = 32 + PQ_PUBLIC_KEY_LEN; // new wallet, new key
pub const CANCEL_RECOVERY_PARAMS_LEN: usize = 0;

/// keccak256(DOMAIN ‖ program_id ‖ genesis ‖ vault ‖ action ‖ nonce ‖
///           expiry_slot ‖ max_fee_bps ‖ params)
#[allow(clippy::too_many_arguments)]
pub fn digest(
    program_id: &[u8; 32],
    vault: &[u8; 32],
    action: u8,
    nonce: u64,
    expiry_slot: u64,
    max_fee_bps: u16,
    params: &[u8],
) -> [u8; 32] {
    solana_keccak_hasher::hashv(&[
        DOMAIN,
        program_id,
        &GENESIS_HASH,
        vault,
        &[action],
        &nonce.to_le_bytes(),
        &expiry_slot.to_le_bytes(),
        &max_fee_bps.to_le_bytes(),
        params,
    ])
    .to_bytes()
}
