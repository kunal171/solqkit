import bs58 from "bs58";
import { Keypair, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction } from "@solana/web3.js";
import { enrollmentInstructions, solqkitProgram } from "solqkit";
import { readApproval, verifyEnrollment } from "./approval.mjs";
import { SponsorError } from "./errors.mjs";

// Discriminator and Wallet::INIT_SPACE in the deployed standalone wallet.
const walletAccountBytes = 218;
const packetBytes = 1232;
const maxRentLamports = 5_000_000;
const maxFeeLamports = 50_000;

const unavailable = () => new SponsorError(503, "Sponsorship is temporarily unavailable.");

async function clockTimestamp(connection) {
  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (!clock || clock.data.length < 40) throw unavailable();
  // Clock's unix_timestamp follows four eight-byte fields.
  return Number(clock.data.readBigInt64LE(32));
}

function receipt({ id, wallet, authority, signature, state, lastValidBlockHeight }) {
  return { id, wallet, authority, signature, state, lastValidBlockHeight };
}

export function createEnrollmentService(config, receipts) {
  const { connection, programId, payer } = config;
  const program = solqkitProgram(connection, programId);

  async function reconcile(row) {
    if (row.state !== "pending") return receipt(row);
    const { value: [status] } = await connection.getSignatureStatuses([row.signature], { searchTransactionHistory: true });
    if (status?.confirmationStatus === "finalized") {
      return receipt(receipts.finish(row.app, row.id, status.err ? "failed" : "finalized"));
    }
    if (!status && await connection.getBlockHeight("finalized") > row.lastValidBlockHeight) {
      return receipt(receipts.finish(row.app, row.id, "expired"));
    }
    return receipt(row);
  }

  return {
    async deployment() {
      return {
        cluster: config.cluster, programId: programId.toBase58(), origin: config.origin, rpId: config.rpId,
        expiresAt: await clockTimestamp(connection) + 90,
      };
    },
    async lookup(app, id) {
      const row = receipts.find(app.id, id);
      if (!row) throw new SponsorError(404, "Enrollment receipt not found.");
      return reconcile(row);
    },
    async submit(app, id, request) {
      const input = readApproval(request);
      const previous = receipts.find(app.id, id);
      if (previous) return reconcile(receipts.requireUnchanged(previous, input.fingerprint));
      const { wallet, authority, proof } = await verifyEnrollment(input, config, await clockTimestamp(connection));
      const existing = await connection.getAccountInfo(wallet, "finalized");
      if (existing?.owner.equals(programId)) {
        const concurrent = receipts.find(app.id, id);
        if (concurrent) return reconcile(receipts.requireUnchanged(concurrent, input.fingerprint));
        return { id, wallet: wallet.toBase58(), authority: authority.toBase58(), signature: null, state: "already-enrolled", lastValidBlockHeight: null };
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
      const { value: fee } = await connection.getFeeForMessage(transaction.compileMessage(), "confirmed");
      if (!Number.isSafeInteger(fee) || fee <= 0 || fee > maxFeeLamports) throw unavailable();
      transaction.sign(payer, rentPayer);
      const bytes = transaction.serialize();
      if (bytes.length > packetBytes) throw new SponsorError(400, "Enrollment exceeds the Solana packet limit.");
      const signature = bs58.encode(transaction.signature);
      const reservation = receipts.reserve(app, {
        id, fingerprint: input.fingerprint, wallet: wallet.toBase58(), authority: authority.toBase58(),
        signature, lastValidBlockHeight: recent.lastValidBlockHeight,
      }, config.dailyLimit);
      if (!reservation.created) return reconcile(reservation.row);

      // A lost RPC response leaves the signed signature and reservation intact.
      try {
        await connection.sendRawTransaction(bytes, { preflightCommitment: "confirmed", minContextSlot: context.slot, maxRetries: 3 });
      } catch {
        // Only chain status or finalized blockhash expiry resolves this attempt.
      }
      return receipt(reservation.row);
    },
  };
}
