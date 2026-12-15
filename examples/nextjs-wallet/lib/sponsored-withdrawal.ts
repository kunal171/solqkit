import { PublicKey } from "@solana/web3.js";
import { SPL_TOKEN_PROGRAM_ID, splWithdrawalPayload, WalletActions } from "solqkit";
import type { DemoDeployment } from "./deployment";
import {
  requestSponsorAssertion, sponsorRequest, validateSponsorDeployment, type EnrollmentDraft, type SponsorDeployment,
} from "./sponsored-enrollment";

const ataProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export type WithdrawalRequest = { mint: string; recipient: string; amount: string };
type Transfer = WithdrawalRequest & {
  source: string;
  destination: string;
  amountAtoms: string;
  decimals: number;
};
export type WithdrawalReview = SponsorDeployment & {
  wallet: string;
  authority: string;
  nonce: string;
  transfer: Transfer;
};
export type WithdrawalReceipt = {
  id: string;
  wallet: string;
  authority: string;
  signature: string;
  state: "pending" | "finalized" | "expired" | "failed";
  transfer: Transfer;
};

function ata(owner: string, mint: string) {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBytes(), SPL_TOKEN_PROGRAM_ID.toBytes(), new PublicKey(mint).toBytes()], ataProgram,
  )[0].toBase58();
}

function validateTransfer(transfer: Transfer, wallet: EnrollmentDraft, request: WithdrawalRequest) {
  const [whole, fraction = ""] = request.amount.split(".");
  if (!Number.isInteger(transfer.decimals) || transfer.decimals < 0 || transfer.decimals > 255 ||
    !/^\d{1,20}(\.\d{1,255})?$/.test(request.amount) || fraction.length > transfer.decimals ||
    BigInt(whole + fraction.padEnd(transfer.decimals, "0")).toString() !== transfer.amountAtoms ||
    transfer.mint !== request.mint || transfer.recipient !== request.recipient || transfer.amount !== request.amount ||
    transfer.source !== ata(wallet.authority, request.mint) || transfer.destination !== ata(request.recipient, request.mint)) {
    throw new Error("The sponsor returned a different withdrawal.");
  }
}

export async function reviewSponsoredWithdrawal(
  endpoint: string, deployment: DemoDeployment, wallet: EnrollmentDraft, request: WithdrawalRequest,
) {
  const options = await sponsorRequest<WithdrawalReview>(endpoint + "/withdrawal-options", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: wallet.wallet, ...request }),
  });
  validateSponsorDeployment(options, deployment);
  validateTransfer(options.transfer, wallet, request);
  if (options.wallet !== wallet.wallet || options.authority !== wallet.authority || !/^\d{1,20}$/.test(options.nonce)) {
    throw new Error("The sponsor returned a different wallet or an invalid nonce.");
  }
  return options;
}

function checkedReceipt(receipt: WithdrawalReceipt, id: string, wallet: EnrollmentDraft, review: WithdrawalReview) {
  if (receipt.id !== id || receipt.wallet !== wallet.wallet || receipt.authority !== wallet.authority ||
    !["pending", "finalized", "expired", "failed"].includes(receipt.state)) {
    throw new Error("The sponsor returned a different withdrawal receipt.");
  }
  validateTransfer(receipt.transfer, wallet, review.transfer);
  if (receipt.transfer.amountAtoms !== review.transfer.amountAtoms || receipt.transfer.decimals !== review.transfer.decimals) {
    throw new Error("The receipt amount differs from the reviewed transfer.");
  }
  return receipt;
}

export async function submitSponsoredWithdrawal(
  endpoint: string, wallet: EnrollmentDraft, review: WithdrawalReview, id: string, beforeSubmission: () => void,
) {
  const { mint, source, destination, recipient, amount, amountAtoms } = review.transfer;
  const payload = await splWithdrawalPayload(
    new PublicKey(source), new PublicKey(mint), new PublicKey(destination), new PublicKey(recipient), BigInt(amountAtoms),
  );
  const assertion = await requestSponsorAssertion(wallet.credentialId, review.rpId, {
    program: new PublicKey(review.programId), wallet: new PublicKey(wallet.wallet), nonce: BigInt(review.nonce),
    expiresAt: BigInt(review.expiresAt), action: WalletActions.withdrawSplTokens, payload,
  });
  beforeSubmission();
  const receipt = await sponsorRequest<WithdrawalReceipt>(endpoint + "/withdrawals/" + id, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet: wallet.wallet, mint, recipient, amount, nonce: review.nonce, expiresAt: review.expiresAt, ...assertion,
    }),
  });
  return checkedReceipt(receipt, id, wallet, review);
}

export async function lookupSponsoredWithdrawal(
  endpoint: string, wallet: EnrollmentDraft, review: WithdrawalReview, id: string,
) {
  const receipt = await sponsorRequest<WithdrawalReceipt>(endpoint + "/withdrawals/" + id);
  return checkedReceipt(receipt, id, wallet, review);
}
