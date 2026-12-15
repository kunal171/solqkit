# Devnet hybrid withdrawal smoke test

Use a standalone Devnet program, a funded Devnet CLI wallet, and an HTTPS
origin you control. The wallet demo uses test tokens minted by the demo and
submits only to Solana Devnet in this mode.

## Try the hosted demo

Open the [SolQKit Devnet demo](https://solqkit-devnet.vercel.app/) and
select **Test Wallet**. It uses this standalone Devnet deployment.

| Setting | Value |
| --- | --- |
| Program ID | [`2MEBNFFYZWwekHNNuJaH9zF9QMHR8hCiuYWgEw6G4Fo7`](https://explorer.solana.com/address/2MEBNFFYZWwekHNNuJaH9zF9QMHR8hCiuYWgEw6G4Fo7?cluster=devnet) |
| HTTPS origin | `https://solqkit-devnet.vercel.app` |
| WebAuthn RP ID | `solqkit-devnet.vercel.app` |

Follow the [withdrawal steps](#verify-the-withdrawal) using Devnet SOL
and the test tokens created by the demo.

## Build and deploy

Use a separate Devnet program keypair. Keep it and the build outside the
repository. The program embeds the program ID, RP ID, and browser origin
at build time.

```sh
export SOLQKIT_PROGRAM_ID="$(solana-keygen pubkey "$SOLQKIT_DEVNET_PROGRAM_KEYPAIR")"
export SOLQKIT_RP_ID=wallet-devnet.example.com
export SOLQKIT_ORIGIN=https://wallet-devnet.example.com
export SOLQKIT_DEMO_CLUSTER=devnet

cargo build-sbf --arch v3 \
  --manifest-path programs/solqkit-wallet/Cargo.toml \
  --sbf-out-dir "$SOLQKIT_DEVNET_BUILD_DIR" -- --locked

solana program deploy "$SOLQKIT_DEVNET_BUILD_DIR/solqkit_wallet.so" \
  --url devnet --program-id "$SOLQKIT_DEVNET_PROGRAM_KEYPAIR"
```

Replace the example host with your HTTPS origin. Set
`SOLQKIT_DEVNET_PROGRAM_KEYPAIR` to the local JSON file for the standalone
program and `SOLQKIT_DEVNET_BUILD_DIR` to a dedicated build output directory.
The Solana CLI wallet pays deployment fees and becomes the upgrade authority
by default. [Solana deployment documentation](https://solana.com/developers/docs/programs/deploying)

## Preflight and start

```sh
npm --prefix packages/sdk run demo -- --preflight
npm --prefix packages/sdk run demo
```

The read-only preflight verifies the Devnet cluster and confirms the program
account is executable. Terminate HTTPS at the configured origin and proxy
requests to the demo server at `127.0.0.1:4173`. The browser must load the
exact configured origin so the passkey assertion matches the program.

## Verify the withdrawal

1. Open **Test Wallet** and click **Create passkey wallet**. Fund the public
   fee-payer address shown by the demo with 0.05 Devnet SOL. Keep the tab
   open, then click **Create passkey wallet** again.
2. Set and confirm a unique backup passphrase, enable Falcon, and download
   the encrypted backup. Record the wallet address and its approval policy.
3. Open the same origin in a fresh browser profile with access to the same
   passkey. Import the backup and enter its passphrase. Fund the new test
   payer shown by the demo, re-enter the passphrase and retry restore.
   Check that the wallet address and hybrid policy match the original.
4. Review a small test-token withdrawal. Record the mint, source and
   destination accounts, amount, and displayed recipient. Approve it and
   check that the recipient's balance increases by the reviewed amount.
5. Check the returned signature against Devnet and record the confirmed
   transaction with its token balances.

```sh
solana confirm --url devnet --verbose "$SOLQKIT_WITHDRAWAL_SIGNATURE"
```

If confirmation is interrupted, use **Check previous transaction**. The
demo records the signed transaction ID before broadcasting and queries that
same signature. For a confirmed transaction, inspect the instruction and
token balances before making another withdrawal. If the status is unknown,
keep the signature and check it again before continuing.

## Verified run

On 15 December 2026, Chromium restored the encrypted backup in a fresh
browser context using the original virtual passkey. The wallet kept its
`Passkey + Falcon-512` policy. After the test dropped the withdrawal's RPC
response, **Check previous transaction** found the original signature and
refreshed the balance. The test submitted the withdrawal once.

| Evidence | Result |
| --- | --- |
| Program source | [`01fd0ab`](https://github.com/kunal171/solqkit/tree/01fd0ab3a19fb36f68b30da65c9c794a606f7428) |
| Program SHA-256 | `d8e2e2527870d7a102053f36986b4bc1947bf640a1ff2ff8287aff4cc317d744` |
| Withdrawal | [Confirmed Devnet transaction](https://explorer.solana.com/tx/2koB9TABxf5kR4t3qiqo3inh7KK1mUnydaE3LM8yx1hAyD6LhprxLygxB5tDnYf7vjhCtmxbHGcyJa4FHvGgvzfE?cluster=devnet) |
| Slot | `533241437` |
| Recipient token balance | `0` → `1.25` test tokens |

The downloaded on-chain program matched the SBF build byte for byte.
