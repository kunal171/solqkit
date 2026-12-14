import { getBase58Decoder } from "@solana/kit";

const base58 = getBase58Decoder();

/** Keeps the original Devnet signature available after an interrupted confirmation. */
export function devnetSubmission(connection, storage, slot, lock) {
  const pending = () => JSON.parse(storage.getItem(slot) ?? "null");

  async function reconcile() {
    return lock(async () => {
      const entry = pending();
      if (!entry) return null;
      const { signature, lastValidBlockHeight } = entry;
      const { value: [status] } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
        storage.removeItem(slot);
        return { signature, state: status.err ? "failed" : "confirmed" };
      }
      if (!status && await connection.getBlockHeight("confirmed") > lastValidBlockHeight) {
        storage.removeItem(slot);
        return { signature, state: "expired" };
      }
      return { signature, state: "pending" };
    });
  }

  async function submit(transaction, signers) {
    return lock(async () => {
      const previous = pending();
      if (previous) throw new Error(`Check the previous transaction before sending again. Signature ${previous.signature}`);
      const recent = await connection.getLatestBlockhash("confirmed");
      transaction.recentBlockhash = recent.blockhash;
      transaction.feePayer = signers[0].publicKey;
      transaction.sign(...signers);
      const signature = base58.decode(transaction.signature);
      // Record before broadcast so an interrupted browser session cannot lose the signature.
      storage.setItem(slot, JSON.stringify({ signature, lastValidBlockHeight: recent.lastValidBlockHeight }));
      let confirmed;
      try {
        const sent = await connection.sendRawTransaction(transaction.serialize(), { preflightCommitment: "confirmed" });
        if (sent !== signature) throw new Error("RPC returned a different signature");
        confirmed = await connection.confirmTransaction({ ...recent, signature }, "confirmed");
      } catch {
        throw new Error(`Confirmation unavailable. Check the previous transaction. Signature ${signature}`);
      }
      storage.removeItem(slot);
      if (confirmed.value.err) throw new Error(`Devnet transaction failed. Signature ${signature}`);
      return signature;
    });
  }

  return { reconcile, submit };
}
