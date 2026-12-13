import { compressedCredentialKey, requestWalletApproval, toBase64url, type Action } from "./proofs.js";
import { Buffer } from "buffer";

/** Store this public metadata alongside the wallet's enrollment salt. */
export type WalletCredential = {
  id: string;
  publicKey: Uint8Array;
};

/**
 * Creates an ES256 spending credential in the current browser. Enrollment
 * later proves possession on-chain with a fresh assertion. An app that uses
 * the credential for account login also needs its own registration ceremony.
 */
export async function createWalletCredential(options: {
  rpId: string;
  rpName: string;
  user: { handle: Uint8Array; name: string; displayName: string };
}): Promise<WalletCredential> {
  const { user } = options;
  if (!user.handle.length || user.handle.length > 64) {
    throw new Error("Expected a WebAuthn user handle of 1 to 64 bytes");
  }
  const { startRegistration } = await import("@simplewebauthn/browser");
  const credential = await startRegistration({
    optionsJSON: {
      rp: { id: options.rpId, name: options.rpName },
      user: { id: toBase64url(Buffer.from(user.handle)), name: user.name, displayName: user.displayName },
      challenge: toBase64url(Buffer.from(crypto.getRandomValues(new Uint8Array(32)))),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      attestation: "none",
      timeout: 90_000,
    },
  });
  const { publicKey, publicKeyAlgorithm } = credential.response;
  if (!publicKey || publicKeyAlgorithm !== -7) throw new Error("The browser did not create an ES256 passkey");
  return { id: credential.id, publicKey: await compressedCredentialKey(publicKey) };
}

/** Adapts a browser credential to the action approval interface. */
export function passkeyApprover(credential: WalletCredential, rpId: string) {
  return (action: Action) => requestWalletApproval(credential.id, credential.publicKey, action, rpId);
}
