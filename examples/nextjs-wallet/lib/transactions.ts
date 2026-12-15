import bs58 from "bs58";
import { Connection, Keypair, Transaction, type BlockhashWithExpiryBlockHeight } from "@solana/web3.js";

type Operation = "setup" | "withdrawal";
type Pending = BlockhashWithExpiryBlockHeight & { signature: string; operation: Operation };

/** Tracks the signature before broadcasting so a dropped response cannot trigger a second transfer. */
export function demoTransport(connection: Connection, payer: Keypair) {
  let pending: Pending | undefined;

  return {
    pending: () => pending,
    async submit(transaction: Transaction, operation: Operation, ...signers: Keypair[]) {
      if (pending) throw new Error("Check the previous transaction before continuing.");
      const recent = await connection.getLatestBlockhash("confirmed");
      transaction.feePayer = payer.publicKey;
      transaction.recentBlockhash = recent.blockhash;
      transaction.sign(payer, ...signers);
      if (!transaction.signature) throw new Error("The transaction has no fee payer signature.");
      const signature = bs58.encode(transaction.signature);
      pending = { ...recent, signature, operation };
      let result;
      try {
        const sent = await connection.sendRawTransaction(transaction.serialize(), { preflightCommitment: "confirmed" });
        if (sent !== signature) throw new Error("RPC returned a different signature.");
        result = await connection.confirmTransaction({ ...recent, signature }, "confirmed");
      } catch {
        throw new Error("Confirmation is unavailable. Check the previous transaction.");
      }
      pending = undefined;
      if (result.value.err) throw new Error("Solana rejected the transaction.");
      return signature;
    },
    async check() {
      if (!pending) return;
      const attempt = pending;
      const { value: [status] } = await connection.getSignatureStatuses([attempt.signature], { searchTransactionHistory: true });
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
        pending = undefined;
        return { ...attempt, state: status.err ? "failed" : "confirmed" };
      }
      if (!status && await connection.getBlockHeight("confirmed") > attempt.lastValidBlockHeight) {
        pending = undefined;
        return { ...attempt, state: "expired" };
      }
      return { ...attempt, state: "pending" };
    },
  };
}
