import { PublicKey } from "@solana/web3.js";
import { Buffer } from "buffer";
import type { WalletCredential } from "./credentials.js";
import { fromBase64url, toBase64url } from "./proofs.js";

/** A backup can be opened only for the deployment where the wallet was enrolled. */
export type FalconBackupScope = {
  cluster: "localnet" | "devnet" | "testnet" | "mainnet-beta";
  programId: string;
  origin: string;
  rpId: string;
};

/** The credential is public metadata. The authenticator retains the passkey. */
export type FalconBackupMaterial = {
  secretKey: Uint8Array;
  wallet: string;
  falconKey: string;
  credential: WalletCredential;
  enrollmentSalt: Uint8Array;
  /** Public application metadata authenticated and encrypted with the backup. */
  applicationData?: Uint8Array;
};

const format = "solqkit-falcon-backup";
const version = 1;
const iterations = 600_000;
const secretLength = 1281;
const maxFileSize = 16_384;
const maxApplicationData = 4096;
const utf8 = new TextEncoder();
const decodeUtf8 = new TextDecoder("utf-8", { fatal: true });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44
    || new PublicKey(value).toBase58() !== value) throw new Error("Invalid Solana address in Falcon backup");
  return value;
}

function checkedScope(scope: unknown): FalconBackupScope {
  if (!record(scope)) throw new Error("Invalid Falcon backup scope");
  const { cluster, programId, origin, rpId } = scope;
  if (cluster !== "localnet" && cluster !== "devnet" && cluster !== "testnet" && cluster !== "mainnet-beta") {
    throw new Error("Invalid Falcon backup cluster");
  }
  if (typeof origin !== "string" || typeof rpId !== "string" || !rpId || rpId.length > 253 || origin.length > 270) {
    throw new Error("Invalid Falcon backup origin");
  }
  const url = new URL(origin);
  if (url.origin !== origin
    || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
    || (url.hostname !== rpId && !url.hostname.endsWith("." + rpId))) {
    throw new Error("Invalid Falcon backup origin");
  }
  return { cluster, programId: canonicalAddress(programId), origin, rpId };
}

function encode(value: Uint8Array) {
  return toBase64url(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
}

function decode(value: unknown, min: number, max = min): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new Error("Invalid base64url in Falcon backup");
  }
  const bytes = fromBase64url(value);
  if (bytes.length < min || bytes.length > max || encode(bytes) !== value) {
    throw new Error("Invalid byte length in Falcon backup");
  }
  return Uint8Array.from(bytes);
}

function checkedKey(secretKey: Uint8Array) {
  // Falcon Round 3's compressed private key starts with 0x50 plus log2(512).
  if (secretKey.length !== secretLength || secretKey[0] !== 0x59) {
    throw new Error("Expected a compressed Falcon-512 secret key");
  }
}

function credentialId(value: unknown): string {
  decode(value, 1, 1023);
  return value as string;
}

function checkedPoint(key: Uint8Array) {
  if (key.length !== 33 || (key[0] !== 0x02 && key[0] !== 0x03)) throw new Error("Invalid backup passkey public key");
  return key;
}

async function backupKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage) {
  if (typeof passphrase !== "string" || passphrase.length > 1024) throw new Error("Invalid backup passphrase");
  const normalized = passphrase.normalize("NFC");
  if (Array.from(normalized.trim()).length < 12) throw new Error("Use a backup passphrase of at least 12 characters");
  const password = utf8.encode(normalized);
  try {
    const base = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations },
      base, { name: "AES-GCM", length: 256 }, false, [usage]);
  } finally {
    password.fill(0);
  }
}

function aad(scope: FalconBackupScope) {
  return utf8.encode(JSON.stringify([format, version, scope.cluster, scope.programId, scope.origin, scope.rpId]));
}

/** Encrypts a Falcon key and its restore metadata in a versioned, portable file. */
export async function encryptFalconBackup(
  scope: FalconBackupScope,
  material: FalconBackupMaterial,
  passphrase: string,
): Promise<string> {
  const binding = checkedScope(scope);
  checkedKey(material.secretKey);
  if (material.enrollmentSalt.length !== 32 || (material.applicationData?.length ?? 0) > maxApplicationData) {
    throw new Error("Invalid Falcon backup metadata size");
  }
  const metadata = utf8.encode(JSON.stringify({
    wallet: canonicalAddress(material.wallet),
    falconKey: canonicalAddress(material.falconKey),
    credential: { id: credentialId(material.credential.id), publicKey: encode(checkedPoint(material.credential.publicKey)) },
    enrollmentSalt: encode(material.enrollmentSalt),
    applicationData: encode(material.applicationData ?? new Uint8Array()),
  }));
  const secret = new Uint8Array(secretLength + metadata.length);
  secret.set(material.secretKey);
  secret.set(metadata, secretLength);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const key = await backupKey(passphrase, salt, "encrypt");
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(binding), tagLength: 128 }, key, secret,
    ));
    return JSON.stringify({ format, version, scope: binding, salt: encode(salt), iv: encode(iv), data: encode(ciphertext) });
  } finally {
    secret.fill(0);
  }
}

/** Opens a backup under explicitly supplied deployment settings. */
export async function decryptFalconBackup(
  file: string,
  scope: FalconBackupScope,
  passphrase: string,
): Promise<FalconBackupMaterial> {
  if (typeof file !== "string" || file.length > maxFileSize) throw new Error("Invalid Falcon backup size");
  let value: unknown;
  try {
    value = JSON.parse(file);
  } catch {
    throw new Error("Invalid Falcon backup JSON");
  }
  if (!record(value) || value.format !== format || value.version !== version) {
    throw new Error("Unsupported Falcon backup format");
  }
  const binding = aad(checkedScope(scope));
  const backupBinding = aad(checkedScope(value.scope));
  if (binding.length !== backupBinding.length || !binding.every((byte, index) => backupBinding[index] === byte)) {
    throw new Error("Falcon backup belongs to a different deployment");
  }
  const iv = decode(value.iv, 12);
  const salt = decode(value.salt, 16);
  const ciphertext = decode(value.data, secretLength + 17, maxFileSize);
  const key = await backupKey(passphrase, salt, "decrypt");
  let secret;
  try {
    secret = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: binding, tagLength: 128 }, key, ciphertext,
    ));
  } catch {
    throw new Error("Incorrect passphrase or damaged Falcon backup");
  }
  try {
    const metadata: unknown = JSON.parse(decodeUtf8.decode(secret.subarray(secretLength)));
    if (!record(metadata) || !record(metadata.credential)) throw new Error("Invalid Falcon backup contents");
    checkedKey(secret.subarray(0, secretLength));
    const wallet = canonicalAddress(metadata.wallet);
    const falconKey = canonicalAddress(metadata.falconKey);
    const credential = {
      id: credentialId(metadata.credential.id),
      publicKey: checkedPoint(decode(metadata.credential.publicKey, 33)),
    };
    const enrollmentSalt = decode(metadata.enrollmentSalt, 32);
    const applicationData = decode(metadata.applicationData, 0, maxApplicationData);
    return { secretKey: secret.slice(0, secretLength), wallet, falconKey, credential, enrollmentSalt, applicationData };
  } finally {
    secret.fill(0);
  }
}
