# SafeVaultQ program (phases 1 and 2)

Solana program written with Pinocchio 0.12. It holds SOL in a PDA vault. Every outflow of funds requires two signatures: one from the owner's wallet (Ed25519) and a post-quantum XMSS signature over a message the program recomputes itself.

## Commands

```sh
make test            # SBF localnet build + tests in the Solana VM + clippy -D warnings
make build-devnet    # binary bound to the devnet genesis hash
make build-mainnet   # binary bound to the mainnet genesis hash
```

A build without `--features mainnet|devnet|localnet` does not compile. The tests run `target/deploy/quantum_vault.so`: `make test` always rebuilds it for localnet before running the tests.

## Instructions

| Tag | Instruction | Accounts | Data (after the tag) |
|---|---|---|---|
| 0 | `init_config` | payer s,w · upgrade authority s · config w · treasury w · ProgramData · system | admin 32 · treasury destination 32 · creation fee u64 · commission u16 · withdrawal u16 · deposit cap u64 |
| 1 | `set_fees` | admin s · config w | creation u64 · commission u16 · withdrawal u16 |
| 2 | `withdraw_treasury` | admin s · config · treasury w · destination w | amount u64 |
| 3 | `create_vault` | owner s,w · vault w · buffer w · config · treasury w · system | vault_id u64 · PQ key 41 · max creation fee u64 · expiry u64 · proof tail |
| 4 | `deposit` | depositor s,w · vault w · config · system | amount u64 (rejected above the per-vault cap) |
| 5 | `write_pq_sig` | owner s,w · vault · buffer w · system | nonce u64 · signature head (written only once) |
| 6 | `close_pq_buffer` | owner s,w · vault · buffer w | — (stale buffers only) |
| 7 | `withdraw` | owner s,w · vault w · buffer w · destination w · config · treasury w | header · amount u64 · destination 32 · signature tail |
| 8 | `rotate_key` | owner s,w · vault w · old key buffer w · new key buffer w | header · new key 41 · old tail length u16 · old tail · new tail |
| 9 | `close_vault` | owner s,w · vault w · buffer w · destination w · config · treasury w | header · destination 32 · signature tail |
| 10 | `write_pq_sig_new` | owner s,w · vault (not yet created) · buffer w · system | vault_id u64 · creation proof head |
| 11 | `stake` | owner s,w · vault w · buffer w · stake account w · vote · config · stake program · system | header · index u8 · amount u64 · vote 32 · signature tail |
| 12 | `deactivate` | owner s,w · vault w · buffer w · stake account w · stake program | header · index u8 · signature tail |
| 13 | `reclaim_stake` | vault w · stake account w · config · treasury w · stake program | index u8 (permissionless) |
| 14 | `set_deposit_cap` | admin s · config w | per-vault cap u64 (0 = no deposits, u64 max = unlimited) |

Signed header: `nonce u64 · expiry_slot u64 · max_fee_bps u16`. Everything is little-endian.

Signed message: `keccak256("QVAULT-v1" ‖ program_id ‖ genesis_hash ‖ vault ‖ tag ‖ nonce ‖ expiry_slot ‖ max_fee_bps ‖ params)`. The format is frozen by the `digest_format_is_frozen` test.

## Protected action flow
1. **Tx 1**: `write_pq_sig` creates the buffer `["pqsig", vault, nonce, keccak(head)]` with the first part of the XMSS signature (the SDK writes 800 bytes). The buffer is never modified again.
2. **Tx 2**: the action (`withdraw`, `rotate_key` or `close_vault`) supplies the rest (237 bytes with the SDK). The program reassembles the signature in memory, verifies everything, consumes the leaf and the nonce, closes the buffer (the rent goes back to the owner), then moves the funds.

**Creation and rotation**: the registered key must prove it can sign. To create a vault, `write_pq_sig_new` then `create_vault` (2 tx), with the key signing `CREATE` on nonce 0. For a rotation, two `write_pq_sig` (old key, new key) then `rotate_key` (3 tx). The proof leaf is consumed.

## Staking (phase 2)
- Up to 8 stake accounts per vault, at a fresh address on every stake: `["stake", vault, generation]` (a squatted address blocks nothing). The vault is their only staker and withdrawer, with no lockup or custodian. The owner wallet pays the stake account rent (0.00228 SOL), which is counted as principal.
- `stake` is PQ-signed: the vote account and the amount are in the message, and `max_fee_bps` = maximum accepted commission. The commission is locked per slot: the admin can lower it, not raise it.
- `reclaim_stake` is permissionless: the whole balance goes back to the vault, and the commission applies only to `rewards = reclaimed − principal` (inflation, MEV tips and donations received after staking).
- CPIs use the stake program v5 format (no sysvars). It was checked against the deployed binary (`tests/fixtures/stake_mainnet-beta.so`, identical on devnet, pinned by `tests/stake_probe.rs`). Minimum delegation: 1 SOL.

## Measurements (Solana VM, Mollusk)
- `stake` (XMSS + creation + Initialize + Delegate): **69,282 CU**
- `reclaim_stake`: **16,000 to 22,500 CU**
- `create_vault` (XMSS proof included): **47,109 CU**
- `withdraw` (tx 2, XMSS verification included): **45,435 CU**
- `rotate_key` (two XMSS verifications): **80,995 CU**
- Binary: 49.5 KB

## Tests
- `tests/core.rs`: 42 tests, covering the happy paths and at least one attack test per control of the security checklist.
- `tests/invariants.rs`: reproducible random sequences (4 seeds × 1,500 steps, i.e. ~1,300 legitimate actions, ~4,000 attacks and several key rotations). Checks the core vault invariants.
- **Mutation testing** (done by hand): 27 security checks were disabled one at a time. 26 make at least one test fail. The 27th (pre-funding a PDA from a non-system account) remains covered by the system program itself.
- An internal security review has been completed.
- `tests/recovery.rs`: 22 recovery phrase tests: full flow over 7 days of cluster clock, cancellation by the main key alone, one attack per security review finding (five findings). Mutation testing: 47/47 checks detected.

- `tests/staking.rs`: 16 tests against the real stake program. The last one checks the staking invariant over multi-epoch random sequences (≈200 stakes, ≈180 reclaims at the exact commission, ≈290 premature reclaims rejected with no effect). Mutation testing: 11/11 staking checks detected. Independent staking review: one medium finding fixed (fresh stake address on every stake), one low finding documented.
