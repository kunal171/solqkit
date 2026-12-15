# SolQKit Next.js wallet starter

Install the published [SolQKit tarball](https://github.com/kunal171/solqkit/releases/tag/sdk-v0.1.0),
enroll a passkey wallet, and withdraw 1.25 test tokens. The example uses the
SDK's standalone program and keeps the synthetic fee-payer key in the tab.

## LocalNet

In one terminal at the repository root, build the wallet program and start
a disposable validator.

```sh
cargo build-sbf --arch v3 --manifest-path programs/solqkit-wallet/Cargo.toml -- --locked
solana-test-validator --ledger target/nextjs-demo-ledger --bind-address 127.0.0.1 \
  --rpc-port 17899 --faucet-port 17901 \
  --bpf-program HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m target/deploy/solqkit_wallet.so
```

From this example directory, run `npm ci` and `npm run dev`. Open
[http://localhost:4173](http://localhost:4173) and choose **Start demo**.
Fund the displayed fee payer with
`solana airdrop --url http://127.0.0.1:17899 0.05 YOUR_FEE_PAYER_ADDRESS`.

Keep the tab open. Create the passkey wallet, review the withdrawal,
and approve it. The receipt and recipient balance appear after confirmation.

## Devnet

Open the [hosted starter](https://solqkit-devnet.vercel.app/starter/).
Send Devnet SOL to the displayed fee payer, then follow the same steps.
The app creates its own test mint.

For your own HTTPS origin, deploy a matching program using the
[Devnet guide](../../docs/devnet-smoke.md). Set `SOLQKIT_CLUSTER=devnet`,
`SOLQKIT_PROGRAM_ID` to that deployment, and `SOLQKIT_ORIGIN` to its exact
HTTPS origin before `npm run build`. Next.js writes the static output to
`out/`. Set `SOLQKIT_BASE_PATH` when hosting under a path such as `/starter`.

The starter uses passkey approvals. The [hybrid wallet example](../../docs/devnet-smoke.md)
shows how to enable Falcon and restore an encrypted backup.

## Verified withdrawal

On 15 December 2026, the example built with the released SDK and
Chromium withdrew 1.25 test tokens on LocalNet and hosted Devnet using
a virtual passkey. The Devnet receipt shows the destination balance
increasing from 0 to 1.25.
[Devnet transaction](https://explorer.solana.com/tx/mNzmC6KJbat39HDVW9gxCZ3t6FF4dtFf2bAbwiNvzPkQywtHqyqWDg4gXn8wwYmTCQhKcmW17n6AgBc7FoTdUHU?cluster=devnet)

## Sponsored wallet pilot

Start the [enrollment sponsor](../../services/sponsor/README.md) with a
dedicated test payer and an app token. Stop the static starter before
using the same port for the pilot.

Copy `.env.example` to `.env.sponsor.local`. Set
`SOLQKIT_SPONSOR_APP_TOKEN` to the token configured in the sponsor service.
Set `SOLQKIT_PILOT_PASSWORD` to an independent 32-byte base64url password.
Generate it locally with
`node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'`.

```sh
npm ci
npm run build:sponsored
npm run start:sponsored
```

Open the starter and sign in as `pilot` with the pilot password.
Choose **Create sponsored wallet** and complete passkey registration
and approval. Use **Check enrollment** until the receipt finalizes.
Reloading in the same tab preserves the request ID for receipt recovery.

For a phone on Devnet, configure matching cluster, program ID, and HTTPS
origin in both services. Terminate HTTPS at that exact origin and forward
requests to the loopback Next.js server. Open the HTTPS URL on the phone.
The pilot's backend keeps the app token and sponsor key server-side.

After enrollment, fund the wallet authority's associated token account
for your test mint. Create the recipient's associated token account for
the same legacy SPL mint. In **Withdraw tokens**, enter the mint,
recipient wallet, and decimal amount. Review the exact transfer and
approve with your passkey. The sponsor pays the fee. If confirmation
is interrupted, reload the same tab and use **Check withdrawal receipt**.

### Browser verification

Build the sponsored starter with its default LocalNet origin, then run
`npm --prefix ../../services/sponsor run test:starter`. The test starts
a validator, a sponsor with a synthetic payer, and the starter. It uses
the SDK's Chromium fixture and drops the first enrollment and withdrawal responses before reloading
the tab. It also attempts an altered amount and verifies that only the
approved withdrawal was broadcast. Install the Solana and `spl-token`
CLIs for the test token fixture.

The optional Devnet test uses a dedicated funded payer file in
`SOLQKIT_STARTER_TEST_DEVNET_PAYER`. Build with cluster `devnet`, origin
`https://solqkit-devnet.vercel.app`, and program
`2MEBNFFYZWwekHNNuJaH9zF9QMHR8hCiuYWgEw6G4Fo7` first. The test routes
that origin to the local pilot in Chromium, with a virtual passkey and
a mobile viewport. On 15 December 2026 the enrollment finalized and
the browser recovered its original signature without a second submission.
[Devnet enrollment receipt](https://explorer.solana.com/tx/5C9J9xRf8UBqvmhgcLL5Su9azuJYNnzxZ1m6JUGMcaytqpE1vWtrvpc3PXxa82ApRuH6WGiPHCLSJGegUmYTLe2T?cluster=devnet)

The same Devnet run withdrew 1.25 test tokens to an account whose owner
had zero SOL. The browser recovered the withdrawal signature after
reloading. The sponsor paid 10,000 lamports in transaction fees.
[Devnet withdrawal receipt](https://explorer.solana.com/tx/2EeuiUFobcT8rNzV4xbw72GaGQUgUgwmJ66yNYx5wk91vJSQcHJYGCJsfQQegsYfk6vmS2FsM4JSj1fh19YzCLSG?cluster=devnet)

### Check the pilot before sharing it

Serve the starter on the wallet deployment's configured WebAuthn HTTPS origin.
For a subpath such as `/pilot/`, set `SOLQKIT_BASE_PATH=/pilot` for both the
build and the starter process. The HTTPS proxy must forward the authorization
and origin headers to the starter. Keep the sponsor on loopback and use a
separate Devnet payer and a persistent SQLite receipt directory.

With the pilot password stored in a private local file, run this from the
starter directory:

```sh
node server/check-pilot.mjs https://your-devnet-origin.example/pilot/ /path/to/pilot-password.txt
```

The check requires a password challenge for the page and API, fetches the app
bundle, checks the sponsor deployment and verifies that a cross-origin write
is rejected. It does not send a transaction. For a phone test, open the same
URL and enter `pilot` as the username. Create a wallet, reload to confirm it
reopens, then try a withdrawal from a funded Devnet token account with an
existing recipient token account.
