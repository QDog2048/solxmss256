//! Pinned facts about the ACTUALLY deployed stake program (dump of 2026-12-05,
//! sha256 3d2d39c5...c2c, identical on mainnet/devnet). If a future dump breaks
//! this test, the CPI format in src/processor/stake.rs must be revisited.
use mollusk_svm::{Mollusk, result::ProgramResult};
use solana_account::Account;
use solana_pubkey::Pubkey;
use solana_stake_interface::{instruction as si, program::ID as STAKE, state::{Authorized, Lockup, StakeStateV2}};

#[test]
fn deployed_stake_program_facts() {
    let mut m = Mollusk::default();
    m.add_program(&STAKE, "stake_mainnet-beta");
    // Minimum delegation: 1 SOL.
    let r = m.process_instruction(&si::get_minimum_delegation(), &[]);
    assert!(matches!(r.program_result, ProgramResult::Success));
    assert_eq!(r.return_data, 1_000_000_000u64.to_le_bytes());
    // v5 format without sysvars: Initialize (1 account), Delegate (3 accounts).
    let (auth, stake, vote) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let rent = m.rent().minimum_balance(StakeStateV2::size_of());
    assert_eq!(StakeStateV2::size_of(), quantum_vault::consts::STAKE_ACCOUNT_LEN);
    let mut accts = vec![
        (stake, Account { lamports: rent + 2_000_000_000, data: vec![0; 200], owner: STAKE, executable: false, rent_epoch: 0 }),
        (vote, Account { owner: solana_vote_interface::program::ID, ..Account::default() }),
        (auth, Account::default()),
    ];
    let init = si::initialize(&stake, &Authorized { staker: auth, withdrawer: auth }, &Lockup::default());
    assert_eq!(init.accounts.len(), 1);
    assert_eq!(init.data.len(), 116);
    assert_eq!(&init.data[..4], &0u32.to_le_bytes());
    let r = m.process_instruction(&init, &accts);
    assert!(matches!(r.program_result, ProgramResult::Success));
    accts[0].1 = r.resulting_accounts[0].1.clone();
    let d = si::delegate_stake(&stake, &auth, &vote);
    assert_eq!((d.accounts.len(), d.data.as_slice()), (3, &2u32.to_le_bytes()[..]));
    assert_eq!(si::deactivate_stake(&stake, &auth).data, 5u32.to_le_bytes());
    assert_eq!(&si::withdraw(&stake, &auth, &auth, 7, None).data[..4], &4u32.to_le_bytes());
}
