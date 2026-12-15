import { Buffer } from "buffer";
import { PublicKey } from "@solana/web3.js";
import { createWalletCredential, deriveWallet, fromBase64url, toBase64url, walletChallenge, WalletActions, type Action } from "solqkit";
import type { DemoDeployment } from "./deployment";

export type SponsorDeployment = Pick<DemoDeployment, "cluster" | "programId" | "origin" | "rpId"> & {
  expiresAt: number;
};

type ReceiptState = "pending" | "finalized" | "expired" | "failed" | "already-enrolled";

export type EnrollmentReceipt = {
  id: string;
  wallet: string;
  authority: string;
  signature: string | null;
  state: ReceiptState;
};

export type EnrollmentDraft = {
  credentialId: string;
  publicKey: string;
  salt: string;
  wallet: string;
  authority: string;
  attempt?: { id: string; receipt?: EnrollmentReceipt };
};

export class SponsorRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function sponsorRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, cache: "no-store" });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new SponsorRequestError(response.status, body?.error ?? "The sponsor could not confirm this request.");
  }
  return body;
}

/** Save only public credential metadata before requesting a spending approval. */
export async function newEnrollmentDraft(deployment: DemoDeployment): Promise<EnrollmentDraft> {
  const credential = await createWalletCredential({
    rpId: deployment.rpId,
    rpName: "SolQKit",
    user: {
      handle: crypto.getRandomValues(new Uint8Array(32)),
      name: "solqkit-demo",
      displayName: "SolQKit sponsored wallet",
    },
  });
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const { wallet, authority } = await deriveWallet(new PublicKey(deployment.programId), salt, credential.publicKey);
  return {
    credentialId: credential.id,
    publicKey: toBase64url(Buffer.from(credential.publicKey)),
    salt: toBase64url(Buffer.from(salt)),
    wallet: wallet.toBase58(),
    authority: authority.toBase58(),
  };
}

function validateReceipt(receipt: EnrollmentReceipt, draft: EnrollmentDraft, id: string) {
  if (receipt.id !== id || receipt.wallet !== draft.wallet || receipt.authority !== draft.authority ||
    !["pending", "finalized", "expired", "failed", "already-enrolled"].includes(receipt.state)) {
    throw new Error("The sponsor returned a different enrollment receipt.");
  }
  return receipt;
}

export function validateSponsorDeployment(sponsor: SponsorDeployment, deployment: DemoDeployment) {
  if (sponsor.cluster !== deployment.cluster || sponsor.origin !== deployment.origin ||
    sponsor.programId !== deployment.programId || sponsor.rpId !== deployment.rpId ||
    !Number.isSafeInteger(sponsor.expiresAt) || sponsor.expiresAt <= 0) {
    throw new Error("The sponsor is configured for a different deployment.");
  }
}

export async function requestSponsorAssertion(credentialId: string, rpId: string, action: Action) {
  const challenge = await walletChallenge(action);
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const assertion = await startAuthentication({
    optionsJSON: {
      challenge: toBase64url(challenge),
      rpId,
      allowCredentials: [{ id: credentialId, type: "public-key" }],
      userVerification: "required",
      timeout: 90_000,
    },
  });
  const { clientDataJSON, authenticatorData, signature } = assertion.response;
  return { clientDataJSON, authenticatorData, signature };
}

/** Request WebAuthn approval for the exact PDA and expiry, then send the assertion once. */
export async function submitSponsoredEnrollment(
  endpoint: string,
  deployment: DemoDeployment,
  draft: EnrollmentDraft,
  id: string,
  beforeSubmission: () => void,
) {
  const sponsor = await sponsorRequest<SponsorDeployment>(endpoint + "/deployment");
  validateSponsorDeployment(sponsor, deployment);
  const program = new PublicKey(deployment.programId);
  const { wallet, authority, seed } = await deriveWallet(
    program, fromBase64url(draft.salt), fromBase64url(draft.publicKey),
  );
  if (wallet.toBase58() !== draft.wallet || authority.toBase58() !== draft.authority) throw new Error("The saved wallet details are invalid.");
  const assertion = await requestSponsorAssertion(draft.credentialId, deployment.rpId, {
    program, wallet, nonce: 0n, expiresAt: BigInt(sponsor.expiresAt), action: WalletActions.enroll, payload: seed,
  });
  beforeSubmission();
  const receipt = await sponsorRequest<EnrollmentReceipt>(endpoint + "/enrollments/" + id, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      salt: draft.salt, publicKey: draft.publicKey, expiresAt: sponsor.expiresAt,
      ...assertion,
    }),
  });
  return validateReceipt(receipt, draft, id);
}

export async function lookupSponsoredEnrollment(endpoint: string, draft: EnrollmentDraft, id: string) {
  const receipt = await sponsorRequest<EnrollmentReceipt>(endpoint + "/enrollments/" + id);
  return validateReceipt(receipt, draft, id);
}
