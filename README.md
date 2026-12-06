# SafeVaultQ

A non-custodial SOL vault on Solana where every outflow of funds needs two signatures: the owner's wallet (Ed25519) and a post-quantum hash-based signature (XMSS) checked on-chain. The vault can also stake from inside, and a separate rescue phrase can move control to a new wallet after a 7-day delay that the owner can cancel.

Live on Solana mainnet: https://safevaultq.com · X: [@QDog2048](https://x.com/QDog2048)

| | Address |
|---|---|
| Program | `BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L` |
| Upgrade authority and admin | Squads v4 multisig `DLGg9s5r7hZjthDbjprz6rTZU5LSAUhtfzJujFnir19o` (2 of 3, 7-day time lock) |

This is beta software. It has not had an external audit. Deposits are capped per vault.

## Layout

| Folder | What it is |
|---|---|
| `program/` | The on-chain program (Rust, Pinocchio). Tests run the compiled SBF binary in the Solana VM. |
| `sdk/` | TypeScript SDK: XMSS keys from 24 words, leaf bookkeeping, transaction builders. |
| `app/` | The website and vault app (Astro + React). `app/scan/` is the quantum exposure scanner API (Cloudflare Worker). |
| `ops/squads/` | Scripts to propose, review and sign multisig transactions (fees, deposit cap, treasury, upgrades), with Ledger signing. |
| `paper/` | Source of the technical paper (Typst). The built PDF is in `app/public/papers/`. |

## Build and test

Requirements: Rust with the Solana platform tools (`cargo build-sbf`), Node.js 22, pnpm or npm.

```sh
cd program && make test           # SBF build for localnet, tests, clippy
cd sdk && pnpm install && pnpm test
cd app/scan && npm install && npm test
cd app && npm install && npx astro build --mode mainnet   # needs app/.env.mainnet, see app/env.example
```

## Verify the deployed program

The mainnet binary is built with:

```sh
cd program && cargo build-sbf --arch v3 --features mainnet
```

Tested with solana-cli 4.1.2, cargo-build-sbf 4.1.0, platform-tools v1.54. The output should have SHA-256 `e5e50fa290f1d7421d00dd900f253cc1e98b20e6d3929aae0358b892a18f7c8d`. Compare it with the on-chain program:

```sh
solana program dump -u mainnet-beta BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L onchain.so
# the dump is padded to the program's max length: hash only the first <size of your build> bytes
head -c $(wc -c < target/deploy/quantum_vault.so) onchain.so | shasum -a 256
```

## License

Apache License 2.0, see `LICENSE`.
