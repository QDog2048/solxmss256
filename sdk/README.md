# Quantum Vault SDK (TypeScript)

Encodes the program's instructions byte for byte, derives the XMSS key from the 24-word phrase,
signs with a deterministic salt under the **leaf guard**, and re-verifies everything the RPC returns.
No network call ever contains the phrase.

| Module | Role |
|---|---|
| `constants.ts` | Tags, account offsets, caps, genesis per network (copied from `program/src`) |
| `pda.ts`, `digest.ts` | PDA addresses, signed message (identical to `message::digest`) |
| `instructions.ts` | Encoding of each instruction |
| `keys.ts` | BIP39 phrase (24 words, no passphrase), key derivation, signing |
| `leaves.ts` | Leaf guard: reservation written before signing, identical resend, skip on restore |
| `flows.ts` | Complete flows (creation 2 tx, action 2 tx, rotation 3 tx) |
| `state.ts`, `client.ts` | Account reading and re-verification (owner, size, type, PDA, caps), RPC network |

```sh
pnpm install --ignore-scripts
pnpm test        # 11 end-to-end tests: real binary (localnet build) + real stake program, in LiteSVM
pnpm typecheck
```

The tests require `program/target/deploy/quantum_vault.so` as a localnet build (`make test` in `program/`).

Measurements: write tx 1,121 B (1,133 with priority fees), execution 674 to 848 B, out of 1,232.
