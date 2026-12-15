import { createHash, ECDH, webcrypto } from "node:crypto";
import { deriveWallet, passkeyProof, walletChallenge, WalletActions } from "solqkit";
import { SponsorError } from "./errors.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest();
const invalid = () => new SponsorError(400, "Invalid or expired wallet approval.");

function decode(value, min, max) {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw invalid();
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length < min || bytes.length > max || bytes.toString("base64url") !== value) throw invalid();
  return bytes;
}

const assertionFields = ["expiresAt", "clientDataJSON", "authenticatorData", "signature"];

export function readAssertion(body, intentFields) {
  const fields = [...intentFields, ...assertionFields];
  if (!body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).some((field) => !fields.includes(field)) ||
    !Number.isSafeInteger(body.expiresAt) || body.expiresAt < 1) throw invalid();
  const { expiresAt, clientDataJSON, authenticatorData, signature } = body;
  const clientBytes = decode(clientDataJSON, 1, 384);
  const authBytes = decode(authenticatorData, 37, 37);
  const der = decode(signature, 8, 72);
  // Fixed fields and a normalized encoding make retry comparison independent of JSON key order.
  const fingerprint = hash(JSON.stringify([...intentFields.map((field) => body[field]), expiresAt, clientDataJSON, authenticatorData, signature])).toString("hex");
  return { clientBytes, authBytes, der, expiresAt, fingerprint };
}

export function readApproval(body) {
  const assertion = readAssertion(body, ["salt", "publicKey"]);
  return { ...assertion, salt: decode(body.salt, 32, 32), key: decode(body.publicKey, 33, 33) };
}

export async function verifyEnrollment(input, config, now) {
  const { salt, key, expiresAt } = input;
  const { wallet, authority, seed } = await deriveWallet(config.programId, salt, key);
  const action = {
    program: config.programId, wallet, nonce: 0n, expiresAt: BigInt(expiresAt),
    action: WalletActions.enroll, payload: seed,
  };
  return { wallet, authority, proof: await verifyAssertion(input, config, key, action, now) };
}

/** Verify the exact origin, credential and wallet action before any sponsor signature. */
export async function verifyAssertion(input, { origin, rpId }, key, action, now) {
  const { clientBytes, authBytes, der, expiresAt } = input;
  if (expiresAt <= now || expiresAt > now + 120) throw invalid();
  try {
    const expected = await walletChallenge(action);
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
    return proof;
  } catch {
    throw invalid();
  }
}
