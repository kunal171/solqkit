import { isRecord, type AppRequest, type ApprovalRequest } from "./protocol.js";

export class ExtensionUnavailable extends Error {}

/** Crosses the page-to-content-script boundary with one correlated response. */
export function request<T>(message: AppRequest | ApprovalRequest): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function receive(event: MessageEvent<unknown>) {
      const data = event.data;
      if (event.source !== window || event.origin !== location.origin || !isRecord(data)
        || data.type !== "solqkit:response" || data.id !== id || !isRecord(data.reply)) return;
      cleanup();
      if (data.reply.ok === true) resolve(data.reply.value as T);
      else {
        const ErrorType = data.reply.unavailable === true ? ExtensionUnavailable : Error;
        reject(new ErrorType(typeof data.reply.error === "string" ? data.reply.error : "SolQKit request failed"));
      }
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new ExtensionUnavailable("SolQKit extension did not respond"));
    }, 5_000);
    function cleanup() {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
    }
    window.addEventListener("message", receive);
    window.postMessage({ type: "solqkit:request", id, request: message }, location.origin);
  });
}
