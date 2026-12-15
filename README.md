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

**Token Review** looks up a Solana mainnet mint by address and shows the token
name, USD price, reported liquidity, and 24-hour volume. **Hot Tokens** lists
tokens from CoinGecko's trending Solana pools, with latest pool prices and
24-hour, 7-day, and 30-day charts. Prices refresh once a minute while the
tab is visible.

Create `packages/sdk/.env` from [the example](packages/sdk/.env.example) and
set `COINGECKO_API_KEY`. Use `COINGECKO_API_PLAN=demo` with a Demo key or
`pro` with an Analyst or other paid key. The server fetches token metadata,
prices, trending pools, and OHLCV candles and caches results for one minute.
The browser requests only the local server's market routes.
[CoinGecko Demo API](https://docs.coingecko.com/demo/reference/authentication) ·
[CoinGecko Pro API](https://docs.coingecko.com/reference/authentication)

```sh
npm --prefix packages/sdk run demo
```

Open <http://localhost:4173>. Token Review and Hot Tokens work independently
of the local validator.

### Test the passkey withdrawal

After building the program and installing the SDK dependencies, run
`npm --prefix packages/sdk exec -- playwright-core install chromium` once,
then run the full local test with synthetic CoinGecko responses.

```sh
npm --prefix packages/sdk run test:browser
```

Chromium tests market lookup, missing and thin markets, chart ranges, and price
refreshes. It also enrolls a virtual passkey on a disposable Solana validator,
enables Falcon, and confirms that the mint, amount and recipient in the
withdrawal preview match the resulting transfer.

To try the full flow with your own passkey, preload the demo mint and run a
fresh local validator in another terminal. The fixture mirrors the USDC mint
address so the approval screen can show market data for the same address.
The displayed price refers to mainnet and the issued test tokens have no USD
value.

```sh
mkdir -p target
node packages/sdk/examples/local-wallet/write-test-mint.mjs target/solqkit-demo-mint.json
solana-test-validator --ledger target/local-demo-ledger --bind-address 127.0.0.1 \
  --rpc-port 17899 --faucet-port 17901 \
  --bpf-program HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m target/deploy/solqkit_wallet.so \
  --account EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v target/solqkit-demo-mint.json
```

Open **Test Wallet** in the running demo, enroll a passkey, and set a
passphrase before enabling Falcon. The wallet saves an encrypted backup
before activating Falcon. Download a copy and store its passphrase
separately. Use **Restore wallet** to unlock the saved wallet or import the
file in another browser profile with the original passkey available.

Reuse the mint JSON if it already exists and choose a new ledger path when
changing genesis fixtures. See the [Devnet smoke test](docs/devnet-smoke.md)
for a standalone deployment and receipt checks.

## Browser extension

The Chrome demo connects two local app origins through Wallet Standard. You
can test connection with a public fixture account or link an enrolled LocalNet
wallet to request a Falcon-512 withdrawal.
Install the browser once with
`npm --prefix packages/sdk exec -- playwright-core install chromium`, then run
`npm --prefix packages/sdk run test:extension` to test site permissions.

[Download the Chrome demo ZIP](https://github.com/kunal171/solqkit/releases/tag/extension-v0.2.0)
and extract it, or build the extension from source. Run
`npm --prefix packages/sdk run demo:extension` to start the test apps. Use
**Load unpacked** on `chrome://extensions` to load the extracted or printed extension
directory. Open a test page, click **Connect SolQKit**, then approve the exact
origin from the extension popup.

For a withdrawal, start the validator and wallet using the instructions
above. In **Test Wallet**, create the passkey wallet, enable Falcon, then click
**Link to Chrome demo**. From the connected local app, request a withdrawal.
Choose **Review withdrawal** in the extension and approve the source,
destination, mint, and amount in the wallet tab. The confirmed transaction
signature appears in the app. For example, 1,250,000 base units withdraw
1.25 test tokens from the demo's six-decimal mint.

Keep the unlocked LocalNet wallet tab open for approvals. It holds the
decrypted test Falcon key in memory and is the WebAuthn approval origin. The extension stages requests and remembers
their state across worker restarts. A request that loses confirmation is
never submitted again automatically.

Run the full browser flow with the wallet program built and local ports free.

```sh
npm --prefix packages/sdk run test:extension-withdrawal
```

[SolQKit development roadmap](docs/roadmap.md)

## TypeScript SDK releases

Install the SDK and Wallet Standard connector from the
[SDK release](https://github.com/kunal171/solqkit/releases/tag/sdk-v0.1.0).
The [SDK guide](packages/sdk/README.md) covers deployment configuration,
wallet approvals and application transports. The
[Next.js starter](examples/nextjs-wallet) runs a passkey enrollment and test
withdrawal using the published SDK.
