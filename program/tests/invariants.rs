//! Property-based fuzzing (invariants 1, 3, 5, 6): random but reproducible
//! sequences of legitimate operations and attacks, executed in the Solana VM.
//! Long-running fuzzing (Trident) is planned for phase 4.
mod common;
use common::*;
use quantum_vault::state::vault as V;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

fn run_seed(seed: u64, steps: usize) {
    let mut rng = Rng(seed);
    let h = H::new();
    let mut keys = vec![PqKey::new(1)];
    let (owner, v) = h.vault(&keys[0], 50 * SOL);
    let attacker = h.funded(100_000 * SOL);
    let dest = h.funded(SOL);
    let rent = h.rent(V::LEN);
    let mut last_valid: Option<(Action, Vec<u8>)> = None;
    let (mut ok_count, mut rejected) = (0, 0);

    for step in 0..steps {
        let nonce = h.vault_u64(&v, V::NONCE);
        let next_leaf = h.vault_u32(&v, V::NEXT_LEAF);
        let key_index = h.vault_u32(&v, V::KEY_INDEX);
        let ki = key_index as usize;
        let (bal, d0, t0) = (h.lamports(&v), h.lamports(&dest), h.lamports(&treasury_pda()));
        let free = bal - rent;
        let op = rng.below(9);
        // `legit`: the operation carries a valid dual signature and must succeed.
        let (res, legit, is_rotate) = match op {
            // Legitimate withdrawal (sometimes skipping leaves).
            0 | 1 if next_leaf + 3 <= 247 && free > 0 => {
                let leaf = next_leaf + rng.below(3) as u32;
                let a = Action::withdraw(nonce, 1 + rng.below(free.min(5 * SOL)), dest);
                let sig = keys[ki].sign(leaf, &a.digest(&v));
                let r = h.exec_sig(owner, v, &a, &sig);
                last_valid = Some((a, sig));
                (r, true, false)
            }
            // Rotation when nearing the reserve.
            0 | 1 => {
                let nk = PqKey::new(keys.len() as u8 + 1);
                let proof = rng.below(3) as u32;
                let r = h.rotate(owner, v, nonce, &keys[ki], 248 + rng.below(8) as u32, &nk, proof);
                keys.push(nk);
                (r, true, true)
            }
            // Third-party deposit.
            2 => {
                let amt = 1 + rng.below(3 * SOL);
                ok(&h.run(&ix_deposit(attacker, v, amt)));
                assert_eq!(h.lamports(&v), bal + amt);
                continue;
            }
            // Replay of the last valid signature.
            3 => match &last_valid {
                Some((a, sig)) => (h.exec_sig(owner, v, a, sig), false, false),
                None => continue,
            },
            // Tampered signature (one random byte).
            4 => {
                let a = Action::withdraw(nonce, 1 + rng.below(free.max(1)), dest);
                let mut sig = keys[ki].sign(next_leaf, &a.digest(&v));
                let i = rng.below(sig.len() as u64) as usize;
                sig[i] ^= 1 << rng.below(8);
                (h.exec_sig(owner, v, &a, &sig), false, false)
            }
            // Parameters tampered after signing (amount or destination).
            5 => {
                let signed = Action::withdraw(nonce, 1 + rng.below(free.max(1)), dest);
                let sig = keys[ki].sign(next_leaf, &signed.digest(&v));
                let forged = if rng.below(2) == 0 {
                    Action::withdraw(nonce, free, dest)
                } else {
                    Action::withdraw(nonce, 1 + rng.below(free.max(1)), attacker)
                };
                if forged.params == signed.params {
                    continue;
                }
                (h.exec_sig(owner, v, &forged, &sig), false, false)
            }
            // The attacker signs the transaction with their wallet (PQ key known).
            6 => {
                let a = Action::withdraw(nonce, 1 + rng.below(free.max(1)), attacker);
                (h.exec(attacker, v, &keys[ki], next_leaf, &a), false, false)
            }
            // Leaf already consumed.
            7 if next_leaf > 0 => {
                let a = Action::withdraw(nonce, 1, dest);
                (h.exec(owner, v, &keys[ki], rng.below(next_leaf as u64) as u32, &a), false, false)
            }
            // Withdrawal that would drain the rent.
            _ => {
                let a = Action::withdraw(nonce, bal - rent + 1 + rng.below(rent), dest);
                if next_leaf > 247 {
                    continue;
                }
                (h.exec(owner, v, &keys[ki], next_leaf, &a), false, false)
            }
        };

        let (bal2, d1, t1) = (h.lamports(&v), h.lamports(&dest), h.lamports(&treasury_pda()));
        let (nonce2, leaf2, ki2) = (h.vault_u64(&v, V::NONCE), h.vault_u32(&v, V::NEXT_LEAF), h.vault_u32(&v, V::KEY_INDEX));
        let ctx = format!("seed {seed}, step {step}, op {op}");
        if legit {
            ok(&res);
            ok_count += 1;
            // Invariant 3: nonce exactly +1; leaf increasing (or new key).
            assert_eq!(nonce2, nonce + 1, "{ctx}");
            if is_rotate {
                assert!(leaf2 >= 1 && ki2 == key_index + 1, "{ctx}");
            } else {
                assert!(leaf2 > next_leaf, "{ctx}");
                // Lamport-exact accounting: vault outflow = destination + fees.
                assert_eq!(bal - bal2, (d1 - d0) + (t1 - t0), "{ctx}");
            }
        } else {
            // Invariants 1 and 6: without a valid, fresh dual signature, nothing moves.
            fails(&res);
            rejected += 1;
            assert_eq!((bal2, nonce2, leaf2, ki2), (bal, nonce, next_leaf, key_index), "{ctx}");
            assert_eq!((d1, t1), (d0, t0), "{ctx}");
        }
        // Invariant 5: never below rent.
        assert!(bal2 >= rent, "{ctx}");
    }
    eprintln!("seed {seed}: {ok_count} legitimate actions, {rejected} attacks rejected, {} keys", keys.len());
    assert!(ok_count > 0 && rejected > 0 && keys.len() >= 2, "rotation not covered");
}

#[test]
fn invariants_hold_under_random_sequences() {
    for seed in [0x9E37_79B9_7F4A_7C15, 0xD1B5_4A32_D192_ED03, 0xABCD_EF01_2345_6789, 42] {
        run_seed(seed, 1_500);
    }
}
