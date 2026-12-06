//! Constants fixed in the code. The fee caps can only be changed
//! by a program upgrade.

/// Domain separator of the signed message.
pub const DOMAIN: &[u8; 9] = b"QVAULT-v1";

#[cfg(any(
    all(feature = "mainnet", feature = "devnet"),
    all(feature = "mainnet", feature = "localnet"),
    all(feature = "devnet", feature = "localnet"),
))]
compile_error!("choose exactly ONE network: mainnet, devnet or localnet");
#[cfg(not(any(feature = "mainnet", feature = "devnet", feature = "localnet")))]
compile_error!("choose a network: --features mainnet | devnet | localnet");

/// Network genesis hash: prevents cross-network replay.
/// mainnet-beta: 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d
#[cfg(feature = "mainnet")]
pub const GENESIS_HASH: [u8; 32] = [
    69, 41, 105, 152, 166, 248, 226, 167, 132, 219, 93, 159, 149, 225, 143, 194, 63, 112, 68, 26,
    16, 57, 68, 104, 1, 8, 152, 121, 176, 140, 126, 240,
];
/// devnet: EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG
#[cfg(feature = "devnet")]
pub const GENESIS_HASH: [u8; 32] = [
    206, 89, 219, 80, 128, 252, 44, 109, 59, 207, 124, 169, 7, 18, 211, 194, 229, 230, 194, 143,
    39, 240, 223, 187, 153, 83, 189, 176, 137, 76, 3, 171,
];
/// Local tests: fixed separator, matches no real network.
#[cfg(feature = "localnet")]
pub const GENESIS_HASH: [u8; 32] = *b"QVAULT-localnet-not-a-real-chain";

/// BPFLoaderUpgradeab1e11111111111111111111111
pub const BPF_LOADER_UPGRADEABLE: [u8; 32] = [
    2, 168, 246, 145, 78, 136, 161, 176, 226, 16, 21, 62, 247, 99, 174, 43, 0, 194, 185, 61, 22,
    193, 36, 210, 192, 83, 122, 16, 4, 128, 0, 0,
];

pub const SEED_CONFIG: &[u8] = b"config";
pub const SEED_TREASURY: &[u8] = b"treasury";
pub const SEED_VAULT: &[u8] = b"vault";
pub const SEED_PQSIG: &[u8] = b"pqsig";
pub const SEED_PQREC: &[u8] = b"pqrec";
pub const SEED_STAKE: &[u8] = b"stake";

/// Stake11111111111111111111111111111111111111 (native stake program).
pub const STAKE_PROGRAM: [u8; 32] = [
    6, 161, 216, 23, 145, 55, 84, 42, 152, 52, 55, 189, 254, 42, 122, 178, 85, 127, 83, 92, 138,
    120, 114, 43, 104, 164, 157, 192, 0, 0, 0, 0,
];
/// Size of a stake account (StakeStateV2).
pub const STAKE_ACCOUNT_LEN: usize = 200;
/// Stake accounts per vault.
pub const MAX_STAKE_ACCOUNTS: u8 = 8;

/// Hard-coded caps.
pub const MAX_CREATE_FEE_LAMPORTS: u64 = 500_000_000; // 0.5 SOL
pub const MAX_COMMISSION_BPS: u16 = 2_000; // 20%
pub const MAX_WITHDRAW_FEE_BPS: u16 = 100; // 1%
pub const BPS_DENOMINATOR: u64 = 10_000;

/// XMSS: 256 leaves; the last 8 are reserved for `rotate_key`.
pub const LEAVES: u32 = solana_xmss::LEAVES;
pub const ROTATION_RESERVE: u32 = 8;
pub const LAST_ORDINARY_LEAF: u32 = LEAVES - ROTATION_RESERVE - 1; // 247

pub const PQ_PUBLIC_KEY_LEN: usize = solana_xmss::PUBLIC_KEY_LEN; // 41
pub const PQ_SIGNATURE_LEN: usize = solana_xmss::SIGNATURE_LEN; // 1037

/// Recovery delay: 7 days, in seconds (cluster Unix clock).
pub const RECOVERY_DELAY_SECS: i64 = 7 * 24 * 60 * 60;
