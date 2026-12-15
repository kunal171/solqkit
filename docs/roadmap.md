# SolQKit development roadmap

SolQKit gives Solana apps reusable tools to create passkey wallets, approve
on-chain actions, and optionally require a Falcon-512 approval. The project
includes the wallet program, a TypeScript SDK, and examples that developers
can run against a local validator.

## Where we are

- **Wallet program.** A passkey controls a PDA that can hold and withdraw
  legacy SPL tokens. Hybrid mode requires Falcon-512 and the passkey for
  sensitive actions. An optional Outcomia adapter retains scoped binary
  trading and collateral operations.
- **SDK.** TypeScript builders and workflows cover passkey enrollment, Falcon
  activation, and withdrawal. Apps supply the fee payer and transaction
  transport. The package builds from source.
- **Verification.** The Chromium LocalNet demo enrolls a virtual passkey,
  enables Falcon, and withdraws test tokens. LiteSVM covers mismatched proofs,
  altered transfer details, and replay. The browser also restores an encrypted
  Falcon backup in a fresh profile and confirms a LocalNet withdrawal with
  the original passkey.
- **Browser extension.** The Chrome reference connects a fixture account
  through Wallet Standard. It can also request a legacy SPL withdrawal from
  the linked LocalNet wallet and return the confirmed signature. The tests
  cover per-site consent, request expiry, transfer changes, duplicate
  requests, and a service worker restart.

## Milestones

| Milestone | Work | Done when |
| --- | --- | --- |
| **1. Extension connection ✓** | Build a Chrome extension shell, a Wallet Standard connector, and permissions per site. Use a fixture wallet to test discovery, connection, and disconnect. | Playwright connects and disconnects on one origin, verifies a separate grant on a second origin, and checks that revocation removes account access. |
| **2. LocalNet extension withdrawal ✓** | Connect the extension to the existing approval page and SDK. Add a typed legacy SPL withdrawal and return the confirmed transaction signature to the app. | A browser test withdraws tokens with a passkey and Falcon. It also covers rejection, expiry, changed transfer details, duplicate requests, and a worker restart while approval is pending. |
| **3. Key storage and Devnet ✓** | Add encrypted Falcon key storage and a restorable backup. Document Devnet deployment, its program ID and WebAuthn configuration, and a reproducible smoke test. | Restore the wallet in a fresh browser profile, complete a hybrid Devnet withdrawal, and verify the balance and receipt. After a lost confirmation, check the original signature before retrying. |
| **4. Outcomia and SDK release ✓** | Connect Outcomia through SolQKit. Keep its browser-wallet linking flow and publish the core SDK and extension connector with a standalone Next.js example. | Outcomia and the starter app both complete a Devnet withdrawal. A fresh project can install the packages, build the example, and follow the same steps from the docs. |
| **5. Mobile and wallet service** | Add phone approvals and a hosted API for wallet onboarding, fee sponsorship, and transaction receipts. Reuse the Outcomia trading adapter for short sessions with a fresh approval for each withdrawal. | A phone can approve the wallet flow on Devnet. Tests cover app isolation, fee quotas, duplicate requests, session expiry and revocation, and independent submission during a service outage. |
| **6. Wallet policies and launch readiness** | Design passkey rotation, Falcon rotation, and recovery policies. Add deployment checks, upgrade-authority controls, and release verification. | LocalNet and Devnet tests exercise rotation and recovery, show that revoked keys and stale approvals fail, and record program build hashes, transaction sizes, and compute usage. Complete an independent security review before recommending production use. |

## Integration design

- **App SDK and extension.** Use Wallet Standard for discovery and account
  changes. Expose SolQKit actions through a typed feature. A PDA authorizes
  transfers through its program. Apps that require ordinary transaction or
  message signatures from a wallet address need a separate integration.
  [Wallet Standard](https://github.com/wallet-standard/wallet-standard/blob/master/extensions/solana.md) ·
  [Solana PDA derivation](https://solana.com/developers/docs/core/pda/pda-derivation)
- **Request permissions.** Derive the requesting origin and tab from browser
  metadata. Bind the single-use request to the origin, tab, wallet, cluster,
  exact action and expiry. Show the recipient, mint, source account and amount
  from the payload that will be signed. Recheck access after a worker restart.
  [Chrome messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging) ·
  [Service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- **Passkey origin and mobile.** Start with the wallet's configured WebAuthn
  origin. Use the LocalNet demo origin for fixtures and a configured HTTPS
  origin for Devnet. Test cross-device approval before extending the flow to
  mobile browsers. Treat website sign-in, wallet linking, and fund movement
  as separate approvals.
- **Falcon storage and recovery.** First restore the same Falcon key from an
  encrypted backup. On-chain rotation and recovery are later wallet policies
  with their own tests. Keep Falcon secrets, passkey assertions, and session
  secrets out of connector responses and application logs.
- **Sponsors and app adapters.** The sponsor pays fees and submits validated
  instructions. Keep its budget and permissions separate from custody. Scope
  each session to explicit actions and expiry, starting with Outcomia trading.

## Wallet service and optional MPC

Start the wallet-as-a-service API with the existing passkey and Falcon PDA.
Give apps scoped access to onboarding, sponsored submission, and receipt
lookup. Spending keys stay with the user. Document how a user can submit
from the wallet's configured WebAuthn origin with a different fee payer when
the hosted API is unavailable. Publish who controls program upgrades and
what that authority can change before describing the service as
self-custodial.
[Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment)

After the first wallet service release, evaluate MPC as a separate wallet
mode for apps that need standard Solana transaction signatures. Start with
a reviewed 2-of-3 threshold Ed25519 signer. The user holds a device share
and an offline recovery share, and SolQKit holds an optional co-signing
share. Verify that the service share alone cannot sign and that both
user-held shares can recover and sign while the service is offline. Include
share rotation and lost-device recovery in the Devnet tests. Ed25519 MPC
uses classical signatures. The PDA wallet continues to use passkey and
Falcon approvals.
[FROST Ed25519 specification](https://www.rfc-editor.org/rfc/rfc9591.html#section-6.1)

## After the first release

- **Payments.** Add native SOL and Token-2022 transfers after reviewing their
  account rules. Provide a payment or payout example for a second application.
- **Team wallets.** Explore threshold approval, spending limits, and recovery
  for treasury accounts. Define key and signer rotation at enrollment.
- **Additional clients.** Evaluate Firefox, native extension-origin passkeys,
  and native mobile adapters after the Chrome and web flows are verified.
- **Solana post-quantum upgrades.** Revisit fee-payer and session signatures
  when the target network exposes a supported native signing path. Track
  verifier and signing-library updates alongside compatibility tests.

## Start here

The standalone [Devnet smoke test](devnet-smoke.md) verified backup restore,
hybrid withdrawal, and receipt recovery. The
[TypeScript SDK release](https://github.com/kunal171/solqkit/releases/tag/sdk-v0.1.0)
ships the core SDK and extension connector as an installable tarball.

The [Next.js starter](../examples/nextjs-wallet) and
[Outcomia integration](https://github.com/kunal171/outcomia/pull/272)
both enrolled a virtual passkey and withdrew 1.25 test tokens on Devnet on
15 December 2026. The receipts record the transfer and recipient balance.
[Starter withdrawal](https://explorer.solana.com/tx/mNzmC6KJbat39HDVW9gxCZ3t6FF4dtFf2bAbwiNvzPkQywtHqyqWDg4gXn8wwYmTCQhKcmW17n6AgBc7FoTdUHU?cluster=devnet)
· [Outcomia withdrawal](https://explorer.solana.com/tx/3pm7tZUQVy3opr37g2AaLRgoZbgu2DjWfb3auUexnz1ZJmJiyNM9UttnqU7UrJkaGF64f3MWTsVeWnWhpRyMZXqt?cluster=devnet)

[SolQKit 0.1.0 on npm](https://www.npmjs.com/package/solqkit/v/0.1.0) ships the same tarball.

The [enrollment sponsor](../services/sponsor) verifies passkey approvals
and returns app-scoped receipts. LocalNet tests cover fee caps, duplicate
requests, and receipt recovery across a service restart.

The [Next.js pilot](../examples/nextjs-wallet/README.md#sponsored-wallet-pilot)
uses the sponsor through an authenticated server adapter. Mobile-sized
Chromium verified enrollment and receipt recovery on LocalNet and Devnet.

The pilot also sponsors legacy SPL withdrawals from passkey wallets.
It binds the transfer to the current wallet nonce and returns the same
receipt after an interrupted response. The Devnet browser test finalized
a 1.25-token sponsored withdrawal and recovered its original signature.
[Devnet withdrawal receipt](https://explorer.solana.com/tx/2EeuiUFobcT8rNzV4xbw72GaGQUgUgwmJ66yNYx5wk91vJSQcHJYGCJsfQQegsYfk6vmS2FsM4JSj1fh19YzCLSG?cluster=devnet)
