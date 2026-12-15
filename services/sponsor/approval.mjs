import { createHash, ECDH, webcrypto } from "node:crypto";
import { deriveWallet, passkeyProof, walletChallenge, WalletActions } from "solqkit";
import { SponsorError } from "./errors.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest();
const invalid = () => new SponsorError(400, "Invalid or expired enrollment approval.");

function decode(value, min, max) {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw invalid();
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length < min || bytes.length > max || bytes.toString("base64url") !== value) throw invalid();
  return bytes;
}

export function readApproval(body) {
  const fields = ["salt", "publicKey", "expiresAt", "clientDataJSON", "authenticatorData", "signature"];
  if (!body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).some((field) => !fields.includes(field)) ||
    !Number.isSafeInteger(body.expiresAt) || body.expiresAt < 1) throw invalid();
  const { expiresAt, clientDataJSON, authenticatorData, signature } = body;
  const salt = decode(body.salt, 32, 32);
  const key = decode(body.publicKey, 33, 33);
  const clientBytes = decode(clientDataJSON, 1, 384);
  const authBytes = decode(authenticatorData, 37, 37);
  const der = decode(signature, 8, 72);
  // Fixed fields and a normalized encoding make retry comparison independent of JSON key order.
  const fingerprint = hash(JSON.stringify([body.salt, body.publicKey, expiresAt, clientDataJSON, authenticatorData, signature])).toString("hex");
  return { salt, key, clientBytes, authBytes, der, expiresAt, fingerprint };
}

/** Verify the exact origin, P-256 assertion and enrollment challenge before any sponsor signature. */
export async function verifyEnrollment(input, { programId, origin, rpId }, now) {
  const { salt, key, clientBytes, authBytes, der, expiresAt } = input;
  if (expiresAt <= now || expiresAt > now + 120) throw invalid();
  try {
    const { wallet, authority, seed } = await deriveWallet(programId, salt, key);
    const expected = await walletChallenge({
      program: programId, wallet, nonce: 0n, expiresAt: BigInt(expiresAt), action: WalletActions.enroll, payload: seed,
    });
    const client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientBytes));
    const flags = authBytes[32];
    if (client.type !== "webauthn.get" || client.origin !== origin ||
      (client.crossOrigin !== undefined && client.crossOrigin !== false) || client.topOrigin != null ||
      client.challenge !== expected.toString("base64url") ||
      !authBytes.subarray(0, 32).equals(hash(rpId)) || (flags & 5) !== 5 || (flags & 0xc0) !== 0) {
      throw invalid();
    }
    // Reuse the SDK's DER normalization and Solana precompile encoding.
    const proof = await passkeyProof(key, BigInt(expiresAt), {
      clientDataJSON: clientBytes.toString("base64url"),
      authenticatorData: authBytes.toString("base64url"),
      signature: der.toString("base64url"),
    });
    const point = ECDH.convertKey(key, "prime256v1", undefined, undefined, "uncompressed");
    const publicKey = await webcrypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const message = Buffer.concat([authBytes, hash(clientBytes)]);
    if (!await webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, proof.signature, message)) {
      throw invalid();
    }
    return { wallet, authority, proof };
  } catch {
    throw invalid();
  }
}
