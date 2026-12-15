# SolQKit TypeScript SDK

Build Solana wallet instructions, enroll a browser spending credential and
approve SPL token withdrawals. The SDK works with the standalone SolQKit
program. It also includes the original Outcomia exchange builders.

## Install

Use Node.js 22.12 or newer. The GitHub release includes the installable
npm tarball, TypeScript declarations, and the Apache 2.0 license.
Add the SDK's dependency overrides to the root `package.json` so npm uses
the audited versions of Anchor's TOML parser and web3.js's RPC client.

```json
{
  "overrides": {
    "@anchor-lang/core": { "toml": "5.0.1" },
    "@solana/web3.js": { "jayson": "5.1.0" }
  }
}
```

```sh
npm install https://github.com/kunal171/solqkit/releases/download/sdk-v0.1.0/solqkit-0.1.0.tgz
```

Import the wallet builders from `solqkit` and the Wallet Standard connector
from `solqkit/extension`.

```ts
import { Connection, PublicKey } from "@solana/web3.js";
import {
  createWalletCredential,
  enrollWallet,
  passkeyApprover,
  solqkitProgram,
  type WalletWorkflow,
} from "solqkit";

const program = solqkitProgram(new Connection(rpcUrl, "confirmed"), new PublicKey(programId));
const credential = await createWalletCredential({
  rpId,
  rpName: "Example app",
  user: { handle: userHandle, name: username, displayName },
});
const workflow: WalletWorkflow = {
  program,
  payer,
  approve: passkeyApprover(credential, rpId),
  submit: submitAndConfirm,
};
const salt = crypto.getRandomValues(new Uint8Array(32));
// Persist the credential metadata and salt before submitting enrollment.
const { wallet, authority } = await enrollWallet(workflow, salt, credential.publicKey);
```

The app supplies its RPC URL, deployment ID, RP settings and fee payer.
`submitAndConfirm` sends the supplied instructions as one transaction and
returns its signature after successful confirmation. Preserve the instruction
order, including the P-256 precompile immediately before the wallet instruction.

To enable hybrid mode, pass a `FalconSigner` to `enableHybridWallet`. Keep the
Falcon secret with your signing provider and retain access to it before enabling
hybrid mode. The SDK submits the staged Falcon proof separately and never needs
the secret key. Use the same signer with `withdrawSplTokens` for a hybrid wallet.
Use the wallet's authority PDA as the owner of its legacy SPL token account.

If your browser bundler leaves Node globals undefined, provide `Buffer` from
the `buffer` package before building Anchor instructions. The local demo shows
the setup.

The program has no Falcon recovery or downgrade. Current fees still use a
classical Solana signer. Use test assets.

## Encrypted Falcon backups

Use `encryptFalconBackup` before activating a Falcon key. Save its JSON
output in origin-scoped storage and offer an encrypted file download.
`decryptFalconBackup` requires the same cluster, program ID, origin, RP ID,
and passphrase. Verify the recovered wallet and Falcon key against the
on-chain policy before using the signer.

Backups include the compressed Falcon secret, the enrollment salt, and
public passkey metadata. Restore still requires access to the original
authenticator or synced passkey. The example keeps decrypted key material
in the wallet tab and stores only ciphertext. Version 1 uses
PBKDF2-HMAC-SHA-256 with 600,000 iterations and AES-256-GCM with a fresh salt
and IV per file. [OWASP PBKDF2 guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2) ·
[Web Crypto AES-GCM parameters](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams)

## Browser extension

Import `registerExtensionWallet` from `solqkit/extension` to register a wallet
with Wallet Standard. It takes wallet metadata and an `ExtensionConnection`
transport that handles site consent and returns public accounts. The
[reference extension](https://github.com/kunal171/solqkit/tree/main/packages/sdk/examples/extension) uses Chrome's service worker for its
site permissions and provides Wallet Standard connect, disconnect, and
account change events.

The optional `solqkit:withdraw` feature requests a legacy SPL withdrawal from
the selected SolQKit account. The app sends the wallet, cluster, mint, source
token account, recipient, destination token account, and exact base-unit
amount. The wallet shows those fields before signing.

```ts
const withdrawal = wallet.features["solqkit:withdraw"];
if (!withdrawal) throw new Error("This wallet does not support SolQKit withdrawals");

const { signature } = await withdrawal.withdraw({
  chain: "solana:localnet",
  wallet: account.address,
  mint,
  source,
  recipient,
  destination,
  amount: "1250000",
});
```

The reference extension uses the already-open LocalNet wallet for passkey and
Falcon approvals and returns only the confirmed signature. Its first signing
demo accepts the linked fixture's mint and token accounts.
