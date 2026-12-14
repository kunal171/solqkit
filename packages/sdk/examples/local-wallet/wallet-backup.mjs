import { falcon512 } from "@noble/post-quantum/falcon.js";
import { PublicKey } from "@solana/web3.js";
import { decryptFalconBackup, deriveFalconKey, deriveWallet, encryptFalconBackup } from "../../dist/index.js";
import { cluster, origin, programId, rpId } from "./config.mjs";

const backupScope = { cluster, programId, origin, rpId };
const backupSlot = cluster === "localnet" ? "solqkit:localnet:falcon-backup" : `solqkit:${cluster}:${programId}:falcon-backup`;

export function loadBackup() {
  try {
    return localStorage.getItem(backupSlot);
  } catch {
    return null;
  }
}

export function saveBackup(backup) {
  try {
    localStorage.setItem(backupSlot, backup);
  } catch {
    throw new Error("The browser could not save the encrypted backup. Enable site storage and try again.");
  }
}

/** Keeps the decrypted signing key in the wallet tab only. */
function falconSigner(secretKey, publicKey) {
  const secret = secretKey.slice();
  return {
    publicKey,
    async sign(message) {
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const signature = falcon512.sign(message, secret);
        if (signature[0] !== 0x39) throw new Error("Expected a compressed Falcon-512 signature");
        // The verifier accepts the compressed signature followed by zero padding.
        if (signature.length <= 666) {
          const wire = new Uint8Array(666);
          wire.set(signature);
          return wire;
        }
      }
      throw new Error("Falcon signature did not fit the Solana verifier format");
    },
  };
}

export async function prepareBackup(wallet, passphrase) {
  const { publicKey, secretKey } = falcon512.keygen();
  try {
    const { key } = await deriveFalconKey(new PublicKey(programId), publicKey);
    const { mint, source, recipient, destination, mirrored } = wallet.tokens;
    const applicationData = new TextEncoder().encode(JSON.stringify({
      mint: mint.toBase58(), source: source.toBase58(), recipient: recipient.toBase58(),
      destination: destination.toBase58(), mirrored,
    }));
    const backup = await encryptFalconBackup(backupScope, {
      secretKey, wallet: wallet.address.toBase58(), falconKey: key.toBase58(),
      credential: wallet.credential, enrollmentSalt: wallet.enrollmentSalt, applicationData,
    }, passphrase);
    // Save the ciphertext before allowing the caller to activate Falcon on-chain.
    saveBackup(backup);
    return { backup, signer: falconSigner(secretKey, publicKey) };
  } finally {
    secretKey.fill(0);
  }
}

/** Re-derive both on-chain identities before making the restored signer available. */
export async function restoreBackup(program, backup, passphrase) {
  const material = await decryptFalconBackup(backup, backupScope, passphrase);
  try {
    const { credential, enrollmentSalt, applicationData } = material;
    const { wallet: address } = await deriveWallet(program.programId, enrollmentSalt, credential.publicKey);
    const publicKey = falcon512.getPublicKey(material.secretKey);
    const { key } = await deriveFalconKey(program.programId, publicKey);
    if (address.toBase58() !== material.wallet || key.toBase58() !== material.falconKey) {
      throw new Error("The backup keys do not match the recorded wallet");
    }
    const account = await program.provider.connection.getAccountInfo(address, "confirmed");
    if (!account?.owner.equals(program.programId)) {
      throw new Error("The wallet in this backup is unavailable on this deployment");
    }
    const { falconKey, pendingFalconKey } = program.coder.accounts.decode("wallet", account.data);
    const enabled = falconKey.equals(key);
    if (!enabled && (!falconKey.equals(PublicKey.default)
      || (!pendingFalconKey.equals(PublicKey.default) && !pendingFalconKey.equals(key)))) {
      throw new Error("The Falcon key in this backup does not match the wallet's on-chain policy");
    }
    const { mint, source, recipient, destination, mirrored } = JSON.parse(new TextDecoder().decode(applicationData));
    return {
      address, credential, enrollmentSalt, enabled,
      tokens: {
        mint: new PublicKey(mint), source: new PublicKey(source), recipient: new PublicKey(recipient),
        destination: new PublicKey(destination), mirrored: mirrored === true,
      },
      signer: falconSigner(material.secretKey, publicKey),
    };
  } finally {
    material.secretKey.fill(0);
  }
}
