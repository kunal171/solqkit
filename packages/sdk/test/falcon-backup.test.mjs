import assert from "node:assert/strict";
import { test } from "node:test";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { Keypair } from "@solana/web3.js";
import { decryptFalconBackup, deriveFalconKey, deriveWallet, encryptFalconBackup } from "../dist/index.js";

const passphrase = "local backup test phrase";
const scope = {
  cluster: "localnet",
  programId: Keypair.generate().publicKey.toBase58(),
  origin: "http://localhost:4173",
  rpId: "localhost",
};

test("a restored Falcon key signs with the original key and authenticates the wallet metadata", async () => {
  const { publicKey, secretKey } = falcon512.keygen();
  const program = Keypair.generate().publicKey;
  const binding = { ...scope, programId: program.toBase58() };
  const passkey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", passkey.publicKey));
  const credential = { id: Buffer.from("test credential").toString("base64url"), publicKey: point.slice(0, 33) };
  credential.publicKey[0] = 2 + (point[64] & 1);
  const enrollmentSalt = crypto.getRandomValues(new Uint8Array(32));
  const { wallet } = await deriveWallet(program, enrollmentSalt, credential.publicKey);
  const { key } = await deriveFalconKey(program, publicKey);
  const material = {
    wallet: wallet.toBase58(),
    falconKey: key.toBase58(),
    credential,
    enrollmentSalt,
    secretKey,
    applicationData: new TextEncoder().encode("fixture metadata"),
  };

  const backup = await encryptFalconBackup(binding, material, passphrase);
  const second = await encryptFalconBackup(binding, material, passphrase);
  const firstEnvelope = JSON.parse(backup);
  const secondEnvelope = JSON.parse(second);
  for (const field of ["salt", "iv", "data"]) assert.notEqual(firstEnvelope[field], secondEnvelope[field]);
  for (const text of [passphrase, material.wallet, material.credential.id, Buffer.from(secretKey).toString("base64url")]) {
    assert.ok(!backup.includes(text));
  }

  const restored = await decryptFalconBackup(backup, binding, passphrase);
  assert.equal(restored.wallet, material.wallet);
  assert.equal(restored.falconKey, material.falconKey);
  assert.equal(restored.credential.id, credential.id);
  assert.deepEqual(restored.credential.publicKey, Uint8Array.from(credential.publicKey));
  assert.deepEqual(restored.enrollmentSalt, enrollmentSalt);
  assert.deepEqual(restored.applicationData, material.applicationData);
  assert.deepEqual(falcon512.getPublicKey(restored.secretKey), publicKey);
  const message = new TextEncoder().encode("restored key test message");
  assert.ok(falcon512.verify(falcon512.sign(message, restored.secretKey), message, publicKey));

  await assert.rejects(decryptFalconBackup(backup, binding, "incorrect passphrase"), /Incorrect passphrase or damaged/);
  await assert.rejects(decryptFalconBackup(backup, { ...binding, cluster: "devnet" }, passphrase), /different deployment/);
  const editedScope = { ...binding, origin: "http://localhost:4174" };
  await assert.rejects(decryptFalconBackup(JSON.stringify({ ...firstEnvelope, scope: editedScope }), editedScope, passphrase),
    /Incorrect passphrase or damaged/);

  const data = Buffer.from(firstEnvelope.data, "base64url");
  data[0] ^= 1;
  await assert.rejects(decryptFalconBackup(JSON.stringify({ ...firstEnvelope, data: data.toString("base64url") }),
    binding, passphrase), /Incorrect passphrase or damaged/);

  await assert.rejects(decryptFalconBackup(JSON.stringify({ ...firstEnvelope, version: 2 }), binding, passphrase),
    /Unsupported Falcon backup format/);
  await assert.rejects(decryptFalconBackup("x".repeat(16_385), binding, passphrase), /Invalid Falcon backup size/);
  await assert.rejects(encryptFalconBackup(binding, material, "short"), /at least 12 characters/);
});
