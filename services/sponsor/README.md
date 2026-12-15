# SolQKit wallet sponsor

An app backend can request sponsored enrollment and withdrawals for the
standalone SolQKit wallet. The app authenticates with a server-side token. Its user approves
enrollment with a passkey at the wallet program's configured origin.

The sponsor builds one enrollment transaction from the verified assertion.
A one-use account pays the exact wallet rent. SQLite stores the signature
and receipt before broadcast, so retries and restarts keep the original
transaction ID. The service also checks app and global rolling daily caps
across both actions.

## Run on LocalNet

Use Node.js 24 or newer and start the disposable validator in the
[Next.js starter instructions](../../examples/nextjs-wallet/README.md#localnet).
From the repository root, prepare a dedicated funded payer.

```sh
solana-keygen new --no-bip39-passphrase --outfile target/sponsor-keypair.json
solana airdrop --url http://127.0.0.1:17899 0.1 "$(solana-keygen pubkey target/sponsor-keypair.json)"
```

Create a random token and a file containing its SHA-256 digest. Save the
printed token in the calling backend's environment or secret store.

```sh
node --input-type=module <<'JS'
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const token = randomBytes(32).toString("base64url");
const tokenSha256 = createHash("sha256").update(token).digest("hex");
writeFileSync("target/sponsor-apps.json",
  JSON.stringify([{ id: "starter", tokenSha256, dailyLimit: 5 }]), { mode: 0o600, flag: "wx" });
console.log(token);
JS
cd services/sponsor
cp .env.example .env
npm ci
npm start
```

The service listens on loopback. An app should authenticate its users on
its own backend and forward sponsorship requests with
`Authorization: Bearer <app-token>`. Keep that token and the sponsor
keypair on the server. Use one persistent receipt database for a given
payer and deployment. Keep the same database across service restarts.

Devnet configuration uses `SOLQKIT_SPONSOR_CLUSTER=devnet`, the matching
HTTPS wallet origin and program, and a dedicated Devnet payer and
database. Use a Devnet RPC URL and set a budget for that deployment.
The service checks the cluster and executable program before listening.

## Enrollment API

All endpoints require an app token.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/deployment` | Cluster, program ID, wallet origin, relying party ID, and expiry using Solana's clock |
| PUT | `/v1/enrollments/{uuid}` | Submit an enrollment approval or return the receipt for the same request |
| GET | `/v1/enrollments/{uuid}` | Look up the calling app's receipt and reconcile its signature |

The request ID is a lowercase v4 UUID. The origin-bound browser derives
the wallet and challenge using `deriveWallet` and `walletChallenge` from
the SDK. Use action `WalletActions.enroll`, nonce `0n`, the derived
wallet seed as the payload, and the service expiry. Ask the credential
for a WebAuthn assertion with user verification required.

Submit JSON with `salt` (32 bytes), `publicKey` (33-byte compressed P-256
key), the integer `expiresAt`, and the WebAuthn response fields
`clientDataJSON`, `authenticatorData`, and `signature`. The byte fields
are unpadded base64url. Use the browser's DER signature from
`startAuthentication`; the sponsor uses the SDK to encode the
Solana P-256 verification instruction.

A submitted receipt has a wallet address, authority PDA, signature,
last valid block height, and one of these states.

- `pending` means the original signature is still being resolved. Poll the
  receipt with the same request ID. Retrying the same request body also
  returns that receipt.
- `finalized` means the original signature finalized successfully.
- `failed` or `expired` permits another attempt with a fresh approval and
  a new request ID. Every reserved attempt counts toward the rolling budgets.
- `already-enrolled` reports a wallet that already exists at finalized
  commitment. This outcome has no sponsored transaction or stored receipt.

## Withdrawal API

| Method | Path | Result |
| --- | --- | --- |
| POST | `/v1/withdrawal-options` | Review the transfer, wallet nonce, and approval expiry |
| PUT | `/v1/withdrawals/{uuid}` | Submit the approved withdrawal or recover its existing receipt |
| GET | `/v1/withdrawals/{uuid}` | Look up the calling app's receipt |

Send `wallet` (the config PDA), `mint`, `recipient` (the wallet address),
and `amount` (a decimal string in whole tokens) to the options endpoint.
The sponsor verifies both existing canonical legacy SPL token accounts and
converts the amount to exact base units using the mint precision.

Show the returned mint, source, recipient, destination, and amount to the
user. Use `splWithdrawalPayload` and `walletChallenge` from the SDK with
the reviewed transfer, returned nonce, expiry, and
`WalletActions.withdrawSplTokens`. Submit the same four fields plus
`nonce`, `expiresAt`, and the raw DER WebAuthn response fields listed for
enrollment.

This path supports passkey wallets and existing associated token accounts.
It pays only the transaction fee. Each withdrawal requires a fresh
approval, and a finalized wallet nonce can be used only once. Receipt
states and request ID retry rules match enrollment. A withdrawal receipt
also includes its reviewed transfer.

## Verification

```sh
npm test
npm run test:localnet
```

The LocalNet test uses the repository's compiled wallet and SDK test
fixtures. Run `npm --prefix ../../packages/sdk ci` if the SDK's local
test dependencies are absent. The test starts its own validator, so leave
ports 17899 and 17901 free.

The [Next.js sponsored starter](../../examples/nextjs-wallet/README.md#sponsored-wallet-pilot)
uses these enrollment endpoints through its authenticated backend.
The pilot also uses the withdrawal endpoints. Physical-phone Devnet verification is pending.
