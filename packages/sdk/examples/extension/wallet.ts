import { registerExtensionWallet } from "../../dist/extension.js";
import {
  chain, consentLifetime, isRecord, isSite, type Decision, type WithdrawalResult,
} from "./protocol.js";
import { ExtensionUnavailable, request } from "./transport.js";

/** Consent is kept in the extension worker. Poll only while a prompt is pending. */
async function connect() {
  const response = await request<{ decision: Decision; requestId?: string }>({ type: "solqkit:app", method: "connect" });
  if (response.decision === "approved") return;
  if (response.decision !== "pending" || !response.requestId) throw new Error("Invalid connection response");
  const expires = Date.now() + consentLifetime;
  while (Date.now() < expires) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const { decision } = await request<{ decision: Decision }>({
      type: "solqkit:app", method: "connectionStatus", requestId: response.requestId,
    });
    if (decision === "approved") return;
    if (decision === "rejected") throw new Error("Connection declined");
  }
  throw new Error("Connection request expired");
}

if (isSite(location.origin) && window === window.top) {
  registerExtensionWallet({
    name: "SolQKit",
    chains: [chain],
    icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAj0lEQVR42mMU11RloAZgYqASGHwGseCXrt27DM5udo7Co5IRV2AjG4EMcBnHRJIpeKSwuAiXd/B7E19go6nGH0ZMuJyDVRtcENODwzhBMhEfCvhDkInIZI0/ceFM2fj1kOAi/EmGtOhvdo7CnyDRzGIktYRE0w83neTox+UuctIRslnkuwhZP7KJjIOuFgEAbyY6C5flp30AAAAASUVORK5CYII=",
  }, {
    async accounts() {
      const result = await request<unknown>({ type: "solqkit:app", method: "accounts" });
      if (!Array.isArray(result)) throw new Error("Invalid SolQKit account response");
      return result.map((account: unknown) => {
        if (!isRecord(account) || typeof account.address !== "string" || !Array.isArray(account.publicKey)
          || account.publicKey.length !== 32
          || account.publicKey.some((byte: unknown) => typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 255)) {
          throw new Error("Invalid SolQKit account");
        }
        return {
          address: account.address, publicKey: Uint8Array.from(account.publicKey), chains: [chain],
          features: account.canWithdraw === true ? ["solqkit:withdraw"] : [],
        };
      });
    },
    connect,
    async disconnect() { await request({ type: "solqkit:app", method: "disconnect" }); },
    onAccountsChanged(listener) {
      window.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (event.source === window && event.origin === location.origin
          && isRecord(event.data) && event.data.type === "solqkit:accountsChanged") listener();
      });
    },
  }, {
    version: "1.0.0",
    async withdraw(transfer) {
      const requestId = crypto.randomUUID();
      const expiresAt = Date.now() + consentLifetime;
      await request({ type: "solqkit:app", method: "withdraw", requestId, expiresAt, transfer });
      // After submission begins, allow time for confirmation without resending.
      const confirmationDeadline = expiresAt + 120_000;
      let missed = 0;
      while (Date.now() < confirmationDeadline) {
        try {
          const result = await request<WithdrawalResult>({ type: "solqkit:app", method: "withdrawalStatus", requestId });
          missed = 0;
          if (result.decision === "confirmed") return { signature: result.signature };
          if (result.decision === "rejected") throw new Error("Withdrawal declined");
          if (result.decision === "failed") throw new Error("Withdrawal did not confirm. Check the wallet before trying again.");
        } catch (error) {
          // An interrupted status read is safe to repeat. The original transfer
          // request and on-chain submission are never sent again here.
          if (!(error instanceof ExtensionUnavailable)) throw error;
          if (++missed >= 3) throw new Error("Lost contact with SolQKit. Check the wallet before trying again.");
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error("Withdrawal confirmation timed out. Check the wallet before trying again.");
    },
  });
}
