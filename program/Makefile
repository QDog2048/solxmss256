# Tests run the SBF binary: always rebuild it for localnet first.
.PHONY: test build-devnet build-mainnet
test:
	cargo build-sbf --arch v3 --features localnet
	cargo test --release --features localnet
	cargo clippy --features localnet --all-targets -- -D warnings
build-devnet:
	cargo build-sbf --arch v3 --features devnet
build-mainnet:
	cargo build-sbf --arch v3 --features mainnet
