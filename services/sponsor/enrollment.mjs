import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { enrollmentInstructions, solqkitProgram } from "solqkit";
import { readApproval, verifyEnrollment } from "./approval.mjs";
import { clockTimestamp, sponsorTransactions, unavailable } from "./transactions.mjs";

// Discriminator and Wallet::INIT_SPACE in the deployed standalone wallet.
const walletAccountBytes = 218;
const maxRentLamports = 5_000_000;

export function createEnrollmentService(config, receipts) {
  const { connection, programId, payer } = config;
  const program = solqkitProgram(connection, programId);
  const transactions = sponsorTransactions(config, receipts, "enrollment");

  return {
    async deployment() {
      return {
        cluster: config.cluster, programId: programId.toBase58(), origin: config.origin, rpId: config.rpId,
        expiresAt: await clockTimestamp(connection) + 90,
      };
    },
    lookup: transactions.lookup,
    async submit(app, id, request) {
      const input = readApproval(request);
      const previous = await transactions.retry(app, id, input.fingerprint);
      if (previous) return previous;
      const { wallet, authority, proof } = await verifyEnrollment(input, config, await clockTimestamp(connection));
      const existing = await connection.getAccountInfo(wallet, "finalized");
      if (existing?.owner.equals(programId)) {
        const concurrent = await transactions.retry(app, id, input.fingerprint);
        return concurrent ?? { id, wallet: wallet.toBase58(), authority: authority.toBase58(),
          signature: null, state: "already-enrolled", lastValidBlockHeight: null };
      }
      const [{ context, value: recent }, rent] = await Promise.all([
        connection.getLatestBlockhashAndContext("confirmed"),
        connection.getMinimumBalanceForRentExemption(walletAccountBytes, "confirmed"),
      ]);
      if (!Number.isSafeInteger(rent) || rent <= 0 || rent > maxRentLamports) throw unavailable();

      // The wallet program sees a one-use rent payer, while the sponsor pays the
      // fee and transfers just the rent in the same atomic transaction.
      const rentPayer = Keypair.generate();
      const instructions = await enrollmentInstructions(program, rentPayer.publicKey, wallet, input.salt, input.key, proof);
      const transaction = new Transaction({ feePayer: payer.publicKey, ...recent }).add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: rentPayer.publicKey, lamports: rent }),
        ...instructions,
      );
      return transactions.submit(app, {
        transaction, signers: [rentPayer], context, recent,
        row: { id, fingerprint: input.fingerprint, wallet: wallet.toBase58(), authority: authority.toBase58() },
      });
    },
  };
}
