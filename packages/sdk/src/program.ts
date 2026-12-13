import { BN, Program, type Idl } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import outcomiaIdl from "./wallet.json" with { type: "json" };
import solqkitIdl from "./wallet-standalone.json" with { type: "json" };
import { passkeyProof } from "./proofs.js";

export type PasskeyProof = Awaited<ReturnType<typeof passkeyProof>>;
export const SPL_TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
type WalletRoute = {
  wallet: PublicKey;
  authority: PublicKey;
  outcomiaProgram: PublicKey;
};

/** Builds instructions for an Outcomia-compatible deployment. */
export function smartWalletProgram(connection: Connection, programId: PublicKey) {
  return new Program({ ...outcomiaIdl, address: programId.toBase58() } as Idl, { connection });
}

/** Builds instructions for a standalone SolQKit deployment. */
export function solqkitProgram(connection: Connection, programId: PublicKey) {
  return new Program({ ...solqkitIdl, address: programId.toBase58() } as Idl, { connection });
}

function approvalData({ approval }: PasskeyProof) {
  return {
    expiresAt: new BN(approval.expiresAt.toString()),
    clientDataJson: approval.clientDataJson,
    authenticatorData: Array.from(approval.authenticatorData),
  };
}

/** Deposit/custody and book builders already emit exchange instructions with
 * the trading owner first. The wallet signs only for that position. */
function exchangeAccounts(route: WalletRoute, exchange: TransactionInstruction) {
  const [owner, ...remaining] = exchange.keys;
  if (
    !exchange.programId.equals(route.outcomiaProgram) ||
    !owner?.isSigner || !owner.pubkey.equals(route.authority)
  ) {
    throw new Error("Exchange instruction does not belong to this wallet");
  }
  if (remaining.some((account) => account.isSigner)) {
    throw new Error("Exchange instruction requires an additional signer");
  }
  return remaining;
}

/** Enrollment can be submitted by a fee payer that has no custody rights. */
export async function enrollmentInstructions(
  program: Program, payer: PublicKey, wallet: PublicKey, salt: Uint8Array, publicKey: Uint8Array,
  proof: PasskeyProof,
) {
  const initialize = await program.methods
    .initializeWallet(Array.from(salt), Array.from(publicKey), approvalData(proof))
    .accountsStrict({ payer, wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId })
    .instruction();
  // The verifier must immediately precede the wallet instruction.
  return [proof.verification, initialize];
}

/** A single signed approval starts a trading session with a bounded expiry. */
export async function sessionInstructions(
  program: Program, wallet: PublicKey, session: PublicKey, expiresAt: bigint, proof: PasskeyProof,
) {
  const authorize = await program.methods
    .authorizeTrades(session, new BN(expiresAt.toString()), approvalData(proof))
    .accountsStrict({ wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
    .instruction();
  return [proof.verification, authorize];
}

/** Uses the same approval rules to revoke the live session before it expires. */
export async function revokeSessionInstructions(program: Program, wallet: PublicKey, proof: PasskeyProof) {
  const revoke = await program.methods.revokeTrades(approvalData(proof))
    .accountsStrict({ wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
    .instruction();
  return [proof.verification, revoke];
}

/** Wraps approved setup, deposit or redemption from an existing exchange builder. */
export async function custodyInstructions(
  program: Program, route: WalletRoute, exchange: TransactionInstruction, proof: PasskeyProof,
) {
  const prepare = await program.methods
    .prepareWallet(exchange.data, approvalData(proof))
    .accountsStrict({ route, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
    .remainingAccounts(exchangeAccounts(route, exchange))
    .instruction();
  return [proof.verification, prepare];
}

/** The caller adds its fee payer and signs with the short-lived trading key. */
export function tradeInstruction(
  program: Program, route: WalletRoute, session: PublicKey, exchange: TransactionInstruction,
) {
  return program.methods.executeTrade(exchange.data)
    .accountsStrict({ route, session })
    .remainingAccounts(exchangeAccounts(route, exchange))
    .instruction();
}

/** Bind the same PDA, SPL accounts and amount that the passkey signed. */
export async function withdrawalInstructions(
  program: Program,
  accounts: {
    route: WalletRoute;
    assetBalance: PublicKey;
    mint: PublicKey;
    walletToken: PublicKey;
    destination: PublicKey;
    vaultAuthority: PublicKey;
    assetVault: PublicKey;
    tokenProgram: PublicKey;
  },
  amount: bigint,
  fromExchange: boolean,
  proof: PasskeyProof,
) {
  const withdraw = await program.methods
    .withdraw(new BN(amount.toString()), fromExchange, approvalData(proof))
    .accountsStrict({ ...accounts, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
    .instruction();
  return [proof.verification, withdraw];
}

/** Builds a transfer from the wallet's SPL token account without an exchange. */
export async function splWithdrawalInstructions(
  program: Program,
  accounts: {
    wallet: PublicKey;
    mint: PublicKey;
    source: PublicKey;
    destination: PublicKey;
  },
  amount: bigint,
  proof: PasskeyProof,
) {
  const { wallet, mint, source, destination } = accounts;
  const [authority] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("authority"), wallet.toBytes()],
    program.programId,
  );
  const withdraw = await program.methods
    .withdrawSplTokens(new BN(amount.toString()), approvalData(proof))
    .accountsStrict({
      manage: { wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY },
      authority,
      mint,
      source,
      destination,
      tokenProgram: SPL_TOKEN_PROGRAM_ID,
    })
    .instruction();
  return [proof.verification, withdraw];
}

/** The client registers the key before asking the passkey to select it. */
export function falconKeyInstruction(
  program: Program, payer: PublicKey, key: PublicKey, digest: Uint8Array, wire: Uint8Array,
) {
  if (digest.length !== 32 || wire.length !== 897) throw new Error("Invalid Falcon public key");
  return program.methods.registerFalconKey(Array.from(digest), Array.from(wire))
    .accountsStrict({ payer, key, systemProgram: SystemProgram.programId })
    .instruction();
}

/** Selects the Falcon key before its proof can be staged for this wallet. */
export async function selectFalconInstructions(
  program: Program, wallet: PublicKey, key: PublicKey, proof: PasskeyProof,
) {
  const select = await program.methods.selectFalconKey(approvalData(proof))
    .accountsStrict({ manage: { wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY }, key })
    .instruction();
  return [proof.verification, select];
}

/** Submit the compute-budget instruction and Falcon proof as their own transaction. */
export async function falconApprovalInstructions(
  program: Program, wallet: PublicKey, key: PublicKey, action: number,
  payload: Uint8Array, expiresAt: bigint, signature: Uint8Array,
) {
  if (payload.length !== 32 || signature.length !== 666) throw new Error("Invalid Falcon approval");
  const stage = await program.methods
    .stageFalconApproval(action, Array.from(payload), new BN(expiresAt.toString()), Array.from(signature))
    .accountsStrict({ wallet, key })
    .instruction();
  return [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), stage];
}

/** Enables hybrid mode after on-chain confirmation of the matching Falcon proof. */
export async function enableFalconInstructions(
  program: Program, wallet: PublicKey, key: PublicKey, proof: PasskeyProof,
) {
  const enable = await program.methods.enableFalcon(key, approvalData(proof))
    .accountsStrict({ wallet, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
    .instruction();
  return [proof.verification, enable];
}
