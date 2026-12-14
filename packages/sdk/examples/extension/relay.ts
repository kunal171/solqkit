import { isAppRequest, isRecord, isRequestId, isSite, type Reply } from "./protocol.js";

if (isSite(location.origin) && window === window.top) {
  window.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (event.source !== window || event.origin !== location.origin || !isRecord(data)
      || data.type !== "solqkit:request" || !isRequestId(data.id) || !isAppRequest(data.request)) return;
    const id = data.id;
    const respond = (reply: Reply) => window.postMessage({ type: "solqkit:response", id, reply }, location.origin);
    void chrome.runtime.sendMessage(data.request).then(respond, () => {
      respond({ ok: false, error: "SolQKit extension is unavailable" });
    });
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !isRecord(message)) return;
    if (message.type === "solqkit:ping") respond(true);
    if (message.type === "solqkit:accountsChanged") {
      window.postMessage({ type: "solqkit:accountsChanged" }, location.origin);
    }
  });
}
