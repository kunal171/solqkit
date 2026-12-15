import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { deriveWallet, walletChallenge, WalletActions } from "solqkit";

const hash = (input) => createHash("sha256").update(input).digest();

/** A synthetic ES256 credential signs the WebAuthn assertion bytes. */
export async function enrollmentFixture({ programId, origin, rpId, expiresAt }, changes = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const key = Buffer.concat([Buffer.from([2 | (y[31] & 1)]), x]);
  const salt = randomBytes(32);
  const { wallet, authority, seed } = await deriveWallet(programId, salt, key);
  const challenge = await walletChallenge({
    program: programId, wallet, nonce: 0n, expiresAt: BigInt(expiresAt),
    action: changes.action ?? WalletActions.enroll, payload: seed,
  });
  const clientData = Buffer.from(JSON.stringify({
    type: "webauthn.get", challenge: challenge.toString("base64url"),
    origin: changes.origin ?? origin, crossOrigin: false,
  }));
  const authData = Buffer.concat([hash(changes.rpId ?? rpId), Buffer.from([changes.flags ?? 5, 0, 0, 0, 0])]);
  const signature = sign("sha256", Buffer.concat([authData, hash(clientData)]), privateKey);
  return {
    wallet, authority,
    body: {
      salt: salt.toString("base64url"),
      publicKey: key.toString("base64url"),
      expiresAt,
      clientDataJSON: clientData.toString("base64url"),
      authenticatorData: authData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
  };
}
