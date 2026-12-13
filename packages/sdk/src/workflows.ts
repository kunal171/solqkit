import type { Program } from "@anchor-lang/core";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  enableFalconInstructions,
  enrollmentInstructions,
  falconApprovalInstructions,
  falconKeyInstruction,
  selectFalconInstructions,
  splWithdrawalInstructions,
  type PasskeyProof,
} from "./program.js";
import {
  deriveFalconKey,
  deriveWallet,
  falconMessage,
  splWithdrawalPayload,
  walletChallenge,
  WalletActions,
  type Action,
} from "./proofs.js";

export type WalletWorkflow = {
  program: Program;
  payer: PublicKey;
  approve(action: Action): Promise<PasskeyProof>;
  /** Returns only after the transaction is confirmed successfully. */
  submit(instructions: TransactionInstruction[]): Promise<string>;
};

export type FalconSigner = {
  /** The 897-byte compressed Falcon-512 public key. */
  publicKey: Uint8Array;
  /** Signs the provided digest and returns the verifier's 666-byte wire signature. */
  sign(message: Uint8Array): Promise<Uint8Array>;
};

type WalletAuthorization = {
  nonce: { toString(): string };
  falconKey: PublicKey;
  pendingFalconKey: PublicKey;
};

async function readWallet(program: Program, wallet: PublicKey) {
  const account = await program.provider.connection.getAccountInfo(wallet, "confirmed");
  if (!account) return null;
  if (!account.owner.equals(program.programId)) throw new Error("Unexpected wallet account owner");
  return program.coder.accounts.decode<WalletAuthorization>("wallet", account.data);
}

async function requireWallet(program: Program, wallet: PublicKey) {
  const state = await readWallet(program, wallet);
  if (!state) throw new Error("Enroll the wallet before requesting approvals");
  return state;
}

async function authorize(
  workflow: WalletWorkflow,
  wallet: PublicKey,
  nonce: bigint,
  code: Action["action"],
  payload: Uint8Array,
  build: (proof: PasskeyProof) => Promise<TransactionInstruction[]>,
  falcon?: { signer: FalconSigner; key: PublicKey },
) {
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 110);
  const action: Action = { program: workflow.program.programId, wallet, nonce, expiresAt, action: code, payload };
  const proof = await workflow.approve(action);
  if (proof.approval.expiresAt !== expiresAt) throw new Error("Passkey approval has a different expiry");

  if (falcon) {
    const message = await falconMessage(falcon.key, await walletChallenge(action));
    const signature = await falcon.signer.sign(message);
    await workflow.submit(await falconApprovalInstructions(
      workflow.program, wallet, falcon.key, code, payload, expiresAt, signature,
    ));
  }
  return workflow.submit(await build(proof));
}

/** Reuse the stored salt when resuming enrollment after a connection failure. */
export async function enrollWallet(workflow: WalletWorkflow, salt: Uint8Array, publicKey: Uint8Array) {
  const { program, payer } = workflow;
  const addresses = await deriveWallet(program.programId, salt, publicKey);
  const { wallet, seed } = addresses;
  if (!(await readWallet(program, wallet))) {
    await authorize(workflow, wallet, 0n, WalletActions.enroll, seed, (proof) =>
      enrollmentInstructions(program, payer, wallet, salt, publicKey, proof));
  }
  return addresses;
}

/** Registers and selects the Falcon key, then activates it with both proofs. */
export async function enableHybridWallet(workflow: WalletWorkflow, wallet: PublicKey, signer: FalconSigner) {
  const { program, payer } = workflow;
  const { key, digest } = await deriveFalconKey(program.programId, signer.publicKey);
  let state = await requireWallet(program, wallet);
  if (state.falconKey.equals(key)) return key;
  if (!state.falconKey.equals(PublicKey.default)) throw new Error("This wallet already has a different Falcon key");

  const keyAccount = await program.provider.connection.getAccountInfo(key, "confirmed");
  if (!keyAccount) {
    await workflow.submit([await falconKeyInstruction(program, payer, key, digest, signer.publicKey)]);
  } else if (!keyAccount.owner.equals(program.programId)) {
    throw new Error("Unexpected Falcon key account owner");
  }
  const payload = key.toBytes();
  if (!state.pendingFalconKey.equals(key)) {
    await authorize(workflow, wallet, BigInt(state.nonce.toString()), WalletActions.selectFalcon, payload, (proof) =>
      selectFalconInstructions(program, wallet, key, proof));
    state = await requireWallet(program, wallet);
  }
  // Key selection consumes an approval. Read its successor nonce for activation.
  await authorize(workflow, wallet, BigInt(state.nonce.toString()), WalletActions.enableFalcon, payload, (proof) =>
    enableFalconInstructions(program, wallet, key, proof), { signer, key });
  return key;
}

/** Withdraws the approved amount using the wallet's current on-chain policy. */
export async function withdrawSplTokens(
  workflow: WalletWorkflow,
  transfer: {
    wallet: PublicKey;
    mint: PublicKey;
    source: PublicKey;
    destination: PublicKey;
    recipient: PublicKey;
    amount: bigint;
  },
  signer?: FalconSigner,
) {
  const { wallet, mint, source, destination, recipient, amount } = transfer;
  if (amount <= 0n || amount > (1n << 64n) - 1n || source.equals(destination)) {
    throw new Error("Expected a positive u64 amount and a separate token destination");
  }
  const { program } = workflow;
  const state = await requireWallet(program, wallet);
  let falcon: { signer: FalconSigner; key: PublicKey } | undefined;
  if (!state.falconKey.equals(PublicKey.default)) {
    if (!signer) throw new Error("This wallet requires a Falcon signer");
    const { key } = await deriveFalconKey(program.programId, signer.publicKey);
    if (!key.equals(state.falconKey)) throw new Error("The Falcon signer does not match this wallet");
    falcon = { signer, key };
  }
  const payload = await splWithdrawalPayload(source, mint, destination, recipient, amount);
  return authorize(workflow, wallet, BigInt(state.nonce.toString()), WalletActions.withdrawSplTokens, payload, (proof) =>
    splWithdrawalInstructions(program, transfer, amount, proof), falcon);
}
