//! Account layout: raw bytes, little-endian, fixed sizes.
//! Every account starts with [discriminator][version][bump].
//! No pointer casts: reads and writes go through checked slices.
use crate::consts::{PQ_PUBLIC_KEY_LEN, PQ_SIGNATURE_LEN};
use crate::error::VaultError;

pub const VERSION: u8 = 1;

pub const DISC_CONFIG: u8 = 1;
pub const DISC_TREASURY: u8 = 2;
pub const DISC_VAULT: u8 = 3;
pub const DISC_PQSIG: u8 = 4;
/// Recovery request buffer: same layout as pqsig, separate address space.
pub const DISC_PQREC: u8 = 5;

pub mod config {
    pub const BUMP: usize = 2;
    pub const TREASURY_BUMP: usize = 3;
    pub const ADMIN: usize = 4; // 32
    pub const TREASURY_DESTINATION: usize = 36; // 32
    pub const CREATE_FEE: usize = 68; // u64
    pub const COMMISSION_BPS: usize = 76; // u16
    pub const WITHDRAW_FEE_BPS: usize = 78; // u16
    /// Per-vault deposit cap, in lamports. 0 = no deposits (safe default), u64::MAX = unlimited.
    pub const DEPOSIT_CAP: usize = 80; // u64
    pub const LEN: usize = 128; // 40 reserved bytes
}

pub mod treasury {
    pub const BUMP: usize = 2;
    pub const LEN: usize = 8;
}

pub mod vault {
    use super::PQ_PUBLIC_KEY_LEN;
    pub const BUMP: usize = 2;
    pub const STATUS: usize = 3;
    pub const OWNER: usize = 4; // 32
    pub const VAULT_ID: usize = 36; // u64
    pub const PQ_KEY: usize = 44; // 41
    pub const NEXT_LEAF: usize = PQ_KEY + PQ_PUBLIC_KEY_LEN; // 85, u32
    pub const KEY_INDEX: usize = 89; // u32
    pub const NONCE: usize = 93; // u64
    pub const CREATED_SLOT: usize = 101; // u64
    /// Bit i = stake slot i in use.
    pub const STAKE_MASK: usize = 109; // u8
    /// Principal of each stake account (rent included): 8 × u64.
    pub const PRINCIPALS: usize = 110; // ..174
    /// Commission locked at stake time: 8 × u16 (the admin can only lower it).
    pub const COMMISSIONS: usize = 174; // ..190
    /// Next stake address generation (u32): each stake gets a never-used
    /// address, so a squatted address blocks nothing.
    pub const NEXT_GEN: usize = 190; // ..194
    /// Generation of each slot: 8 × u32.
    pub const GENS: usize = 194; // ..226
    // --- Recovery ---
    /// Ed25519 wallet that currently signs (OWNER stays the original wallet, fixed in the address).
    pub const AUTHORITY: usize = 226; // 32
    /// 1 = a recovery key is registered.
    pub const REC_SET: usize = 258; // u8
    pub const REC_KEY: usize = 259; // 41
    /// Number of recovery keys registered so far: the next one is derived with this index.
    pub const REC_KEY_INDEX: usize = 300; // u32
    pub const REC_NEXT_LEAF: usize = 304; // u32
    /// Minimum leaf for key NEXT_KEY_MIN_KEY if it becomes a candidate again (rotation or
    /// recovery): a leaf published by a cancelled request is never reused. Bound to
    /// ONE key: a malicious request cannot raise the minimum for other keys.
    pub const NEXT_KEY_MIN_LEAF: usize = 308; // u32
    pub const PENDING: usize = 312; // u8
    pub const PENDING_AUTHORITY: usize = 313; // 32
    pub const PENDING_KEY: usize = 345; // 41
    pub const PENDING_NEXT_LEAF: usize = 386; // u32
    pub const PENDING_KEY_INDEX: usize = 390; // u32
    /// Unix timestamp from which the request can complete.
    pub const PENDING_UNLOCK: usize = 394; // i64 ..402
    pub const NEXT_KEY_MIN_KEY: usize = 402; // 41 ..443
    pub const LEN: usize = 448; // 5 reserved bytes

    pub const STATUS_OPEN: u8 = 0;
    pub const STATUS_CLOSED: u8 = 1;
}

/// Buffer written ONCE, at address ["pqsig", vault, nonce, keccak(head)]:
/// nobody, not even a holder of the Ed25519 key, can modify it.
pub mod pqsig {
    use super::PQ_SIGNATURE_LEN;
    pub const BUMP: usize = 2;
    pub const VAULT: usize = 4; // 32
    pub const NONCE: usize = 36; // u64
    pub const HEAD_HASH: usize = 44; // 32
    pub const HEAD_LEN: usize = 76; // u16
    pub const HEAD: usize = 78; // up to 1037
    pub const LEN: usize = HEAD + PQ_SIGNATURE_LEN; // 1115
}

/// Recovery buffer: same offsets as pqsig, plus the payer. Written by
/// any payer (recovery and cancellation happen without the registered wallet),
/// at address ["pqrec", vault, nonce, keccak(head), payer]: a third party who copies a
/// public signature head creates THEIR OWN buffer, never someone else's.
pub mod pqrec {
    pub const PAYER: usize = super::pqsig::LEN; // 32
    pub const LEN: usize = PAYER + 32; // 1147
}

const _: () = assert!(
    vault::NEXT_LEAF == 85
        && vault::GENS + 32 == vault::AUTHORITY
        && vault::REC_KEY + PQ_PUBLIC_KEY_LEN == vault::REC_KEY_INDEX
        && vault::PENDING_KEY + PQ_PUBLIC_KEY_LEN == vault::PENDING_NEXT_LEAF
        && vault::PENDING_UNLOCK + 8 == vault::NEXT_KEY_MIN_KEY
        && vault::NEXT_KEY_MIN_KEY + PQ_PUBLIC_KEY_LEN <= vault::LEN
);

// --- Bounded access (never panics) ---

#[inline]
pub fn bytes<const N: usize>(d: &[u8], off: usize) -> Result<[u8; N], VaultError> {
    d.get(off..off + N)
        .and_then(|s| s.try_into().ok())
        .ok_or(VaultError::WrongAccountType)
}
#[inline]
pub fn slice(d: &[u8], off: usize, len: usize) -> Result<&[u8], VaultError> {
    d.get(off..off + len).ok_or(VaultError::WrongAccountType)
}
#[inline]
pub fn put(d: &mut [u8], off: usize, src: &[u8]) -> Result<(), VaultError> {
    d.get_mut(off..off + src.len())
        .ok_or(VaultError::WrongAccountType)?
        .copy_from_slice(src);
    Ok(())
}
#[inline]
pub fn u8_at(d: &[u8], off: usize) -> Result<u8, VaultError> {
    d.get(off).copied().ok_or(VaultError::WrongAccountType)
}
#[inline]
pub fn u16_at(d: &[u8], off: usize) -> Result<u16, VaultError> {
    Ok(u16::from_le_bytes(bytes(d, off)?))
}
#[inline]
pub fn u32_at(d: &[u8], off: usize) -> Result<u32, VaultError> {
    Ok(u32::from_le_bytes(bytes(d, off)?))
}
#[inline]
pub fn i64_at(d: &[u8], off: usize) -> Result<i64, VaultError> {
    Ok(i64::from_le_bytes(bytes(d, off)?))
}
#[inline]
pub fn u64_at(d: &[u8], off: usize) -> Result<u64, VaultError> {
    Ok(u64::from_le_bytes(bytes(d, off)?))
}

/// Checks discriminator, version and exact length.
pub fn check_header(d: &[u8], disc: u8, len: usize) -> Result<(), VaultError> {
    if d.len() != len || u8_at(d, 0)? != disc {
        return Err(VaultError::WrongAccountType);
    }
    if u8_at(d, 1)? != VERSION {
        return Err(VaultError::UnsupportedVersion);
    }
    Ok(())
}
