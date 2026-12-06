//! SafeVaultQ: non-custodial SOL vault protected by a dual signature
//! Ed25519 (wallet) + XMSS (post-quantum).
#![cfg_attr(target_os = "solana", no_std)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

pub mod consts;
pub mod error;
pub mod message;
pub mod processor;
pub mod state;
mod util;

#[cfg(target_os = "solana")]
mod entry {
    pinocchio::program_entrypoint!(crate::processor::process);
    pinocchio::no_allocator!();
    pinocchio::nostd_panic_handler!();
}
