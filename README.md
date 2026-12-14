# SolQKit

Open-source wallet tooling for passkey and post-quantum approvals on Solana.

The wallet uses a P-256 passkey to authorize its PDA. A wallet can opt in to
Falcon-512 so sensitive actions require both signatures. The proof is staged
separately to fit Solana's legacy transaction size limit.

Use test assets. Wallets currently have no recovery or downgrade after Falcon
activation.

## Build and test

```sh
cargo build-sbf --arch v3 --manifest-path programs/solqkit-wallet/Cargo.toml -- --locked
cargo test --locked -p solqkit-wallet
npm --prefix packages/sdk ci
npm --prefix packages/sdk test
```

The default program holds and withdraws legacy SPL tokens without an exchange
program. The optional `outcomia` feature adds the original exchange adapter
and its scoped trading sessions. Its default build profile uses Outcomia's
existing program ID and RP settings.

The standalone default is for local testing at `http://localhost:4173`.
To compile for another deployment, set `SOLQKIT_PROGRAM_ID`, `SOLQKIT_RP_ID`,
and `SOLQKIT_ORIGIN` together. Use a different program ID per cluster.
Assertions must come from the configured origin and RP ID. Changing either
after enrollment can leave existing wallets unable to spend.

Regenerate the default SDK IDL with
`anchor idl build -p solqkit_wallet -o packages/sdk/src/wallet-standalone.json -- --locked`.

## Browser demo

After building the program and installing the SDK dependencies, run
`npm --prefix packages/sdk exec -- playwright-core install chromium` once,
then run the full local test.

```sh
npm --prefix packages/sdk run test:browser
```

The test starts a disposable validator and a local web server. Chromium uses a
virtual passkey to enroll a wallet. It then registers a Falcon key, activates
hybrid approvals and withdraws two test tokens. The test checks the recipient
balance and the confirmed receipt.

To try the demo with your own passkey, run a fresh local validator in one terminal.

```sh
solana-test-validator --ledger target/local-demo-ledger --bind-address 127.0.0.1 \
  --rpc-port 17899 --faucet-port 17901 \
  --bpf-program HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m target/deploy/solqkit_wallet.so
```

In another terminal, run `npm --prefix packages/sdk run demo` and open
<http://localhost:4173>. The demo creates a local fee payer and test mint.
Keep the tab open until the withdrawal finishes because the demo Falcon
key lives in memory.

## Browser extension

The connection demo uses a public fixture wallet and two local app origins.
Install the browser once with
`npm --prefix packages/sdk exec -- playwright-core install chromium`, then run
`npm --prefix packages/sdk run test:extension` to test site permissions.

Run `npm --prefix packages/sdk run demo:extension` to try it manually. Use
**Load unpacked** on `chrome://extensions` to load the printed extension
directory. Open a test page, click **Connect SolQKit**, then approve the exact
origin from the extension popup.

[SolQKit development roadmap](docs/roadmap.md)
