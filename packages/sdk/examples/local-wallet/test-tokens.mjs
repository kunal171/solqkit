import {
  getInitializeAccount3Instruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  getTokenSize,
} from "@solana-program/token";
import { address, createNoopSigner, isSignerRole, isWritableRole } from "@solana/kit";
import {
  Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { SPL_TOKEN_PROGRAM_ID } from "../../dist/index.js";

export const withdrawalAmount = 2_000_000n;
const initialAmount = 10_000_000n;

/** The wallet builders use web3.js 1.x. Convert only the fixture's SPL instructions. */
function legacyInstruction(instruction) {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programAddress),
    keys: instruction.accounts.map(({ address: account, role }) => ({
      pubkey: new PublicKey(account),
      isSigner: isSignerRole(role),
      isWritable: isWritableRole(role),
    })),
    data: Buffer.from(instruction.data),
  });
}

/** Creates a local mint, funds the PDA's token account and returns an empty destination. */
export async function createTestTokens(connection, payer, authority) {
  const mint = Keypair.generate();
  const source = Keypair.generate();
  const destination = Keypair.generate();
  const recipient = payer.publicKey;
  const owner = address(authority.toBase58());
  const recipientAddress = address(recipient.toBase58());
  const mintAddress = address(mint.publicKey.toBase58());
  const sourceAddress = address(source.publicKey.toBase58());
  const destinationAddress = address(destination.publicKey.toBase58());
  const [mintRent, tokenRent] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(getMintSize()),
    connection.getMinimumBalanceForRentExemption(getTokenSize()),
  ]);
  const allocate = (newAccountPubkey, space, lamports) => SystemProgram.createAccount({
    fromPubkey: payer.publicKey,
    newAccountPubkey,
    space,
    lamports,
    programId: SPL_TOKEN_PROGRAM_ID,
  });
  const transaction = new Transaction().add(
    allocate(mint.publicKey, getMintSize(), mintRent),
    legacyInstruction(getInitializeMint2Instruction({ mint: mintAddress, decimals: 6, mintAuthority: recipientAddress })),
    allocate(source.publicKey, getTokenSize(), tokenRent),
    legacyInstruction(getInitializeAccount3Instruction({ account: sourceAddress, mint: mintAddress, owner })),
    allocate(destination.publicKey, getTokenSize(), tokenRent),
    legacyInstruction(getInitializeAccount3Instruction({ account: destinationAddress, mint: mintAddress, owner: recipientAddress })),
    legacyInstruction(getMintToInstruction({
      mint: mintAddress,
      token: sourceAddress,
      mintAuthority: createNoopSigner(recipientAddress),
      amount: initialAmount,
    })),
  );
  await sendAndConfirmTransaction(connection, transaction, [payer, mint, source, destination]);
  return { mint: mint.publicKey, source: source.publicKey, destination: destination.publicKey, recipient };
}
