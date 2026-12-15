import { Buffer } from "buffer";
import {
  getInitializeAccount3Instruction, getInitializeMint2Instruction, getMintSize,
  getMintToInstruction, getTokenSize,
} from "@solana-program/token";
import { address, createNoopSigner, isSignerRole, isWritableRole, type Instruction } from "@solana/kit";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  createWalletCredential, enrollWallet, passkeyApprover, solqkitProgram,
  SPL_TOKEN_PROGRAM_ID, withdrawSplTokens, type WalletCredential, type WalletWorkflow,
} from "solqkit";
import { devnetGenesis, type DemoDeployment } from "./deployment";
import { demoTransport } from "./transactions";

const decimals = 6;
const depositAtoms = 10_000_000n;
const withdrawalAtoms = 1_250_000n; // 1.25 test tokens at six decimals.

/** Adapt test-mint instructions to the SDK's web3.js transaction interface. */
function legacyInstruction(instruction: Instruction) {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programAddress),
    keys: (instruction.accounts ?? []).map((account) => ({
      pubkey: new PublicKey(account.address),
      isSigner: isSignerRole(account.role),
      isWritable: isWritableRole(account.role),
    })),
    data: Buffer.from(instruction.data ?? []),
  });
}

export function createTestWallet(deployment: DemoDeployment) {
  globalThis.Buffer ??= Buffer;
  const connection = new Connection(deployment.rpcUrl, { commitment: "confirmed", wsEndpoint: deployment.wsUrl });
  const payer = Keypair.generate();
  const mint = Keypair.generate();
  const sourceAccount = Keypair.generate();
  const destinationAccount = Keypair.generate();
  const program = solqkitProgram(connection, new PublicKey(deployment.programId));
  const transport = demoTransport(connection, payer);
  const recipient = payer.publicKey;
  let draft: { credential: WalletCredential; salt: Uint8Array } | undefined;
  let accounts: { wallet: PublicKey; source: PublicKey; destination: PublicKey } | undefined;

  function workflow(credential: WalletCredential, operation: "setup" | "withdrawal"): WalletWorkflow {
    return {
      program,
      payer: payer.publicKey,
      approve: passkeyApprover(credential, deployment.rpId),
      submit: (instructions) => transport.submit(new Transaction().add(...instructions), operation),
    };
  }

  return {
    feePayer: payer.publicKey.toBase58(),
    pending: transport.pending,
    check: transport.check,
    async enroll() {
      if (location.origin !== deployment.origin) throw new Error(`Open this demo at ${deployment.origin}.`);
      const [genesis, executable, balance] = await Promise.all([
        connection.getGenesisHash(),
        connection.getAccountInfo(program.programId),
        connection.getBalance(payer.publicKey),
      ]);
      if ((genesis === devnetGenesis) !== (deployment.cluster === "devnet") || !executable?.executable) {
        throw new Error("Check the demo's cluster and deployed wallet program.");
      }
      if (balance < 50_000_000) throw new Error("Fund the test fee payer with 0.05 SOL first.");
      // Reuse the credential and salt if enrollment partially succeeds.
      draft ??= {
        credential: await createWalletCredential({
          rpId: deployment.rpId,
          rpName: "SolQKit",
          user: { handle: crypto.getRandomValues(new Uint8Array(32)), name: "next-demo", displayName: "SolQKit demo" },
        }),
        salt: crypto.getRandomValues(new Uint8Array(32)),
      };
      const { wallet, authority } = await enrollWallet(workflow(draft.credential, "setup"), draft.salt, draft.credential.publicKey);
      const source = sourceAccount.publicKey;
      const destination = destinationAccount.publicKey;
      if (!(await connection.getAccountInfo(mint.publicKey))) {
        const [mintRent, tokenRent] = await Promise.all([
          connection.getMinimumBalanceForRentExemption(getMintSize()),
          connection.getMinimumBalanceForRentExemption(getTokenSize()),
        ]);
        const mintAddress = address(mint.publicKey.toBase58());
        const owner = address(recipient.toBase58());
        const allocate = (newAccountPubkey: PublicKey, space: number, lamports: number) =>
          SystemProgram.createAccount({
            fromPubkey: recipient, newAccountPubkey, space, lamports, programId: SPL_TOKEN_PROGRAM_ID,
          });
        // A single transaction creates the mint and both accounts before funding the PDA.
        const setup = new Transaction().add(
          allocate(mint.publicKey, getMintSize(), mintRent),
          legacyInstruction(getInitializeMint2Instruction({ mint: mintAddress, decimals, mintAuthority: owner })),
          allocate(source, getTokenSize(), tokenRent),
          legacyInstruction(getInitializeAccount3Instruction({
            account: address(source.toBase58()), mint: mintAddress, owner: address(authority.toBase58()),
          })),
          allocate(destination, getTokenSize(), tokenRent),
          legacyInstruction(getInitializeAccount3Instruction({ account: address(destination.toBase58()), mint: mintAddress, owner })),
          legacyInstruction(getMintToInstruction({
            mint: mintAddress, token: address(source.toBase58()), mintAuthority: createNoopSigner(owner), amount: depositAtoms,
          })),
        );
        await transport.submit(setup, "setup", mint, sourceAccount, destinationAccount);
      }
      accounts = { wallet, source, destination };
      return {
        wallet: wallet.toBase58(), source: source.toBase58(), destination: destination.toBase58(),
        mint: mint.publicKey.toBase58(), recipient: recipient.toBase58(),
      };
    },
    async withdraw() {
      if (!draft || !accounts) throw new Error("Create the demo wallet first.");
      return withdrawSplTokens(workflow(draft.credential, "withdrawal"), {
        ...accounts, recipient, mint: mint.publicKey, amount: withdrawalAtoms,
      });
    },
    async balance() {
      if (!accounts) return "Unavailable";
      const { value } = await connection.getTokenAccountBalance(accounts.destination);
      return value.uiAmountString ?? "Unavailable";
    },
  };
}

export type TestWallet = ReturnType<typeof createTestWallet>;
