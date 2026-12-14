import { Keypair, PublicKey } from "@solana/web3.js";

// The demo can mirror this mainnet mint address on a disposable validator.
// Balances issued under the fixture authority are LocalNet test assets.
export const referenceMint = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
export const tokenDecimals = 6;

export function fixtureMintAuthority() {
  // A public, fixed seed used only to issue synthetic tokens on LocalNet.
  const seed = new TextEncoder().encode("solqkit-local-fixture-mint-only!");
  return Keypair.fromSeed(seed);
}
