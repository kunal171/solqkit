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

On 15 December 2026, Chromium installed the released SDK, enrolled a
virtual passkey, and withdrew 1.25 test tokens on LocalNet and the hosted
Devnet starter. The Devnet receipt shows the destination balance
increasing from 0 to 1.25.
[Devnet transaction](https://explorer.solana.com/tx/mNzmC6KJbat39HDVW9gxCZ3t6FF4dtFf2bAbwiNvzPkQywtHqyqWDg4gXn8wwYmTCQhKcmW17n6AgBc7FoTdUHU?cluster=devnet)
