# Devnet hybrid withdrawal smoke test

Use a standalone Devnet program, a funded Devnet CLI wallet, and an HTTPS
origin you control. The wallet demo uses test tokens minted by the demo and
submits only to Solana Devnet in this mode.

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
   payer shown by the demo, retry restore, and check that the wallet
   address and hybrid policy match the original.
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
