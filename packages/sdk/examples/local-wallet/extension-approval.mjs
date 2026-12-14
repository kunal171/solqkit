import { PublicKey } from "@solana/web3.js";
import { withdrawSplTokens } from "../../dist/index.js";
import { chain, isRecord, isRequestId } from "../extension/protocol.ts";
import { request } from "../extension/transport.ts";
import { tokenDecimals } from "./test-mint.mjs";
import { text } from "./token-review.mjs";

function send(message) {
  return request({ type: "solqkit:approval", ...message });
}

function displayAmount(amount) {
  const digits = amount.padStart(tokenDecimals + 1, "0");
  const fraction = digits.slice(-tokenDecimals).replace(/0+$/, "");
  return digits.slice(0, -tokenDecimals) + (fraction ? `.${fraction}` : "");
}

/** Keeps extension review and signing in the existing WebAuthn wallet tab. */
export function setupExtensionApproval({ handle, getWallet, confirmed, report }) {
  const link = document.querySelector("#link-extension");
  const panel = document.querySelector("#extension-review");
  const details = document.querySelector("#extension-transfer");
  const approve = document.querySelector("#approve-extension");
  const decline = document.querySelector("#decline-extension");
  let review;
  let readVersion = 0;

  function close() {
    readVersion += 1;
    review = undefined;
    panel.hidden = true;
  }

  handle(link, async () => {
    const { address, tokens } = getWallet();
    const { mint, source, recipient, destination } = tokens;
    await send({
      method: "register",
      transfer: { chain, wallet: address.toBase58(), mint: mint.toBase58(), source: source.toBase58(),
        recipient: recipient.toBase58(), destination: destination.toBase58() },
    });
    report("Chrome demo linked. Keep this tab open to approve withdrawals.");
  });

  window.addEventListener("message", async (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || !isRecord(data)
      || data.type !== "solqkit:reviewWithdrawal" || !isRequestId(data.requestId)) return;
    const version = ++readVersion;
    try {
      const pending = await send({ method: "read", requestId: data.requestId });
      if (readVersion !== version) return;
      const { transfer } = pending;
      const rows = [
        ["Requesting site", pending.origin],
        ["Network", "LocalNet"],
        ["Wallet", transfer.wallet],
        ["Amount", `${displayAmount(transfer.amount)} test tokens`],
        ["Mint", transfer.mint],
        ["Source account", transfer.source],
        ["Recipient", transfer.recipient],
        ["Destination account", transfer.destination],
      ];
      details.replaceChildren(...rows.map(([label, value]) => {
        const detail = document.createElement("div");
        detail.append(text("dt", label), text("dd", value, "address"));
        return detail;
      }));
      review = pending;
      panel.hidden = false;
      document.querySelector("#wallet-tab").click();
      approve.focus();
    } catch (error) {
      if (readVersion === version) report(error.message);
    }
  });

  handle(decline, async () => {
    const requestId = review?.requestId;
    close();
    if (!requestId) return;
    await send({ method: "reject", requestId });
    report("Withdrawal declined.");
  });

  handle(approve, async () => {
    const pending = review;
    close();
    if (!pending) return;
    const { requestId, transfer } = pending;
    const { address, workflow, signer } = getWallet();
    if (transfer.chain !== chain || address.toBase58() !== transfer.wallet) {
      throw new Error("The withdrawal is for a different test wallet");
    }
    await send({ method: "claim", requestId });
    let signature;
    try {
      signature = await withdrawSplTokens({
        ...workflow,
        async submit(instructions) {
          // Recheck after WebAuthn and again after the staged Falcon proof.
          await send({ method: "submit", requestId });
          return workflow.submit(instructions);
        },
      }, {
        wallet: address, mint: new PublicKey(transfer.mint), source: new PublicKey(transfer.source),
        recipient: new PublicKey(transfer.recipient), destination: new PublicKey(transfer.destination),
        amount: BigInt(transfer.amount),
      }, signer);
    } catch (error) {
      await send({ method: "fail", requestId }).catch(() => {});
      throw error;
    }
    // Show the confirmed signature locally even if the app closed during submission.
    try {
      await send({ method: "confirm", requestId, signature });
    } finally {
      await confirmed(signature, pending.origin);
    }
  });

  return function refresh(busy, enabled) {
    link.disabled = busy || !enabled;
    approve.disabled = decline.disabled = busy || !enabled;
  };
}
