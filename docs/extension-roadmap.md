# SolQKit extension roadmap

Build a Chrome extension that lets Solana apps request actions from a SolQKit
wallet. Publish the connector and extension library so developers can build
clients of their own. Outcomia is the first app we plan to connect.

The existing TypeScript SDK builds and submits the enrollment and withdrawal
instructions. The LocalNet browser test enables Falcon-512 and verifies a
dual-approved withdrawal. The extension will reuse that flow.

## Design

- **App connector.** Register with Wallet Standard for connection and account
  changes. Expose a typed SolQKit feature for supported wallet actions. A
  SolQKit account is a PDA, and the program authorizes its transfers. Apps
  that require arbitrary transaction or message signatures from the wallet
  address need a separate integration.
  [Wallet Standard](https://github.com/wallet-standard/wallet-standard/blob/master/extensions/solana.md) ·
  [Solana PDA derivation](https://solana.com/developers/docs/core/pda/pda-derivation)
- **Extension.** A Chrome Manifest V3 service worker handles site permissions
  and pending requests. The extension popup shows connected sites and the
  selected wallet. The extension identifies the requesting tab and origin
  using browser-supplied metadata. Parse and validate messages at the worker
  boundary, and persist the state needed to resume or expire a request after a
  worker restart.
  [Chrome messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging) ·
  [Service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- **Approval page.** Open the wallet's configured WebAuthn origin for the
  approval. The first LocalNet demo uses `http://localhost:4173`. Use HTTPS
  for Devnet. Show the requesting origin, cluster, mint, source account,
  recipient and amount from the request used to build the on-chain payload.
  Return the confirmed transaction signature to the initiating app. Keep
  passkey metadata and Falcon key material within the wallet's trusted context.

## Milestones

### 1. Connect the extension to a test app

Create a small Chrome extension, a typed connector, and a test page with
**Connect** and **Disconnect**. Use a fixture wallet address while we verify
the connection flow. Ask for explicit approval before exposing the account to
a website. Store grants per exact origin and add a way to revoke them.

**Done when** a Playwright test loads the extension, discovers it from the
test page, connects, receives the account, and disconnects. A second origin
needs its own grant. Account access is revoked when the user disconnects.

### 2. Approve a LocalNet withdrawal

Add one action for transferring legacy SPL tokens. Bind each request to the
origin, tab, wallet, cluster, payload and expiry. Use a single-use request ID
to associate the approval window with the initiating request. Reuse the SDK
to enroll the wallet, activate Falcon and submit the withdrawal.

**Done when** the browser test connects, approves a withdrawal with a virtual
passkey and a test Falcon key, checks the recipient balance and returns a
confirmed signature. Cover user rejection, expiry, a changed recipient or
amount, duplicate submission, and a worker restart while approval is pending.

### 3. Verify durable Falcon keys on Devnet

Add encrypted key storage and a backup that users can restore. Verify restore
on a second browser before enabling hybrid mode with test tokens. Keep the
current on-chain key policy and deployment origin rules for this milestone.

**Done when** a wallet can close and reopen the browser, restore in a fresh
profile, and complete a hybrid Devnet transfer. A retry after lost confirmation
checks the prior transaction before asking for another approval.

### 4. Connect Outcomia and package the SDK

Add SolQKit as an Outcomia wallet option alongside existing wallet access.
Verify the app can connect, identify the intended wallet and show the receipt
for an approved test-token withdrawal. Package the connector and extension
library with a standalone example so another app can reproduce the flow.

**Done when** the package builds from a fresh checkout, the standalone example
and Outcomia both work on Devnet, and the installation and integration steps
are documented.

## Later work

Scoped trading sessions, sponsored fees, Firefox support, native extension
passkey origins, and on-chain recovery or key rotation follow the first
withdrawal flow.

Start with milestone 1 in small commits. Add the extension shell, then the
connection and permissions, then the two-origin browser test.
