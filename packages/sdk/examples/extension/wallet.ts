import { registerExtensionWallet } from "../../dist/extension.js";
import {
  chain, consentLifetime, isRecord, isSite, type AppRequest, type Decision,
} from "./protocol.js";

/** Crosses the page-to-content-script boundary with one correlated response. */
function request<T>(message: AppRequest): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function receive(event: MessageEvent<unknown>) {
      const data = event.data;
      if (event.source !== window || event.origin !== location.origin || !isRecord(data)
        || data.type !== "solqkit:response" || data.id !== id || !isRecord(data.reply)) return;
      cleanup();
      if (data.reply.ok === true) resolve(data.reply.value as T);
      else reject(new Error(typeof data.reply.error === "string" ? data.reply.error : "SolQKit request failed"));
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("SolQKit extension did not respond"));
    }, 5_000);
    function cleanup() {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
    }
    window.addEventListener("message", receive);
    window.postMessage({ type: "solqkit:request", id, request: message }, location.origin);
  });
}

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
        return { address: account.address, publicKey: Uint8Array.from(account.publicKey), chains: [chain], features: [] };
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
  });
}
