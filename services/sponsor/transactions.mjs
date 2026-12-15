import bs58 from "bs58";
import { SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { SponsorError } from "./errors.mjs";

const packetBytes = 1232;
const maxFeeLamports = 50_000;
export const unavailable = () => new SponsorError(503, "Sponsorship is temporarily unavailable.");

export async function clockTimestamp(connection) {
  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (!clock || clock.data.length < 40) throw unavailable();
  // Clock's unix_timestamp follows four eight-byte fields.
  return Number(clock.data.readBigInt64LE(32));
}

function receipt(row) {
  const { id, wallet, authority, signature, state, lastValidBlockHeight, intent } = row;
  const summary = { id, wallet, authority, signature, state, lastValidBlockHeight };
  return intent ? { ...summary, transfer: JSON.parse(intent) } : summary;
}

export function sponsorTransactions({ connection, payer, dailyLimit }, receipts, kind) {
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
    async lookup(app, id) {
      const row = receipts.find(app.id, id);
      if (row?.kind !== kind) throw new SponsorError(404, "Sponsor receipt not found.");
      return reconcile(row);
    },
    async retry(app, id, fingerprint) {
      const previous = receipts.find(app.id, id);
      if (!previous) return null;
      if (previous.kind !== kind) throw new SponsorError(409, "This request ID is already in use.");
      return reconcile(receipts.requireUnchanged(previous, fingerprint));
    },
    async submit(app, { transaction, signers, context, recent, row }) {
      const { value: fee } = await connection.getFeeForMessage(transaction.compileMessage(), "confirmed");
      if (!Number.isSafeInteger(fee) || fee <= 0 || fee > maxFeeLamports) throw unavailable();
      transaction.sign(payer, ...signers);
      const bytes = transaction.serialize();
      if (bytes.length > packetBytes) throw new SponsorError(400, "Transaction exceeds the Solana packet limit.");
      const reservation = receipts.reserve(app, {
        ...row, kind, signature: bs58.encode(transaction.signature), lastValidBlockHeight: recent.lastValidBlockHeight,
      }, dailyLimit);
      if (!reservation.created) return reconcile(reservation.row);

      // An uncertain RPC response keeps the original signature in the durable receipt.
      try {
        await connection.sendRawTransaction(bytes, { preflightCommitment: "confirmed", minContextSlot: context.slot, maxRetries: 3 });
      } catch {
        // Chain status and finalized blockhash expiry resolve ambiguous attempts.
      }
      return receipt(reservation.row);
    },
  };
}
