#!/bin/sh
# Local validator for the mockups: the program in its localnet build,
# loaded as an UPGRADEABLE program (init_config requires the upgrade authority).
# The stake program shipped with the test validator (Agave 4.1.2) is older
# than the mainnet/devnet one: the mainnet dump is loaded instead (tests/fixtures).
# Usage: scripts/localnet.sh   (stays in the foreground; Ctrl-C to stop)
set -e
cd "$(dirname "$0")/.."
PID=$(solana-keygen pubkey localnet/program-id.json)
AUTH=$(solana-keygen pubkey localnet/authority.json)
exec solana-test-validator --reset --quiet --ledger localnet/ledger \
  --upgradeable-program "$PID" ../program/target/deploy/quantum_vault.so "$AUTH" \
  --bpf-program Stake11111111111111111111111111111111111111 ../program/tests/fixtures/stake_mainnet-beta.so \
  --mint "$AUTH" --slots-per-epoch 64
