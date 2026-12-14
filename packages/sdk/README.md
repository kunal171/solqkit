# SolQKit TypeScript SDK

Build Solana wallet instructions, enroll a browser spending credential and
approve SPL token withdrawals. The SDK works with the standalone SolQKit
program. It also includes the original Outcomia exchange builders.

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
