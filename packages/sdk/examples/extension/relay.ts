import { approvalOrigin, isAppRequest, isApprovalRequest, isRecord, isRequestId, isSite, type Reply } from "./protocol.js";

const approvalPage = location.href === approvalOrigin + "/";
if ((approvalPage || isSite(location.origin)) && window === window.top) {
  window.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (event.source !== window || event.origin !== location.origin || !isRecord(data)
      || data.type !== "solqkit:request" || !isRequestId(data.id) || !(approvalPage ? isApprovalRequest(data.request) : isAppRequest(data.request))) return;
    const id = data.id;
    const respond = (reply: Reply) => window.postMessage({ type: "solqkit:response", id, reply }, location.origin);
    void chrome.runtime.sendMessage(data.request).then(respond, () => {
      respond({ ok: false, error: "SolQKit extension is unavailable", unavailable: true });
    });
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !isRecord(message)) return;
    if (message.type === "solqkit:ping") respond(true);
    if (approvalPage && message.type === "solqkit:reviewWithdrawal" && isRequestId(message.requestId)) {
      window.postMessage({ type: message.type, requestId: message.requestId }, location.origin);
      respond(true);
    }
    if (!approvalPage && message.type === "solqkit:accountsChanged") {
      window.postMessage({ type: "solqkit:accountsChanged" }, location.origin);
    }
  });
}
