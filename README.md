# SolQKit

Open-source wallet tooling for passkey and post-quantum approvals on Solana.

SolQKit starts with the wallet program and TypeScript builders developed for
[Outcomia](https://github.com/kunal171/outcomia). The imported code is from
[commit 6ee12cd](https://github.com/kunal171/outcomia/tree/6ee12cd9866861c7e6b95b9be7199b703770715c).
Outcomia is the first application integration.

The wallet uses a P-256 passkey to authorize its PDA. A wallet can opt in to
Falcon-512 so sensitive actions require both signatures. The proof is staged
separately to fit Solana's legacy transaction size limit.

This is development software. Use test assets.

```sh
cargo check --locked
npm --prefix packages/sdk ci
npm --prefix packages/sdk run build
```
