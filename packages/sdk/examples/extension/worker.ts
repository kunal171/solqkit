import { PublicKey } from "@solana/web3.js";
import { connectedSites, documentAlive, getSource, granted, grantKey, notifyTabs, sameSource, type Source } from "./browser.js";
import { activeFixture, pendingWithdrawals, revokeWithdrawals, withdrawalFromApp, withdrawalFromApproval, withdrawalFromPopup } from "./withdrawals.js";
import {
  approvalOrigin, consentLifetime, isAppRequest, isApprovalRequest, isRecord, isRequestId, isSite,
  type Account, type AppRequest, type Decision, type PopupState, type Reply, type Site,
} from "./protocol.js";

type Request = Source & { requestId: string; expiresAt: number; decision: Decision };

const account: Account = {
  // A public fixture PDA. No signing material is used for the connection demo.
  address: "EuEthuzKZmbAmbtu13N1MnWgyJ7CfdyA5YQe6c1AggA9",
  publicKey: [206, 137, 214, 217, 65, 70, 66, 116, 140, 180, 82, 169, 210, 9, 83, 137,
    66, 67, 163, 5, 213, 4, 82, 246, 170, 118, 42, 224, 59, 22, 10, 118],
};
const pendingKey = (id: string) => `request:${id}`;

// Serialize grant decisions and disconnects. Each operation rechecks the
// stored state because MV3 can recreate the worker between requests.
const trustedStorage = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>) {
  const result = queue.then(operation);
  queue = result.catch(() => {});
  return result;
}

/** Session storage preserves unfinished requests across worker restarts. */
async function liveRequests(): Promise<Request[]> {
  const now = Date.now();
  const entries = Object.entries(await chrome.storage.session.get(null))
    .filter(([key]) => key.startsWith("request:")) as [string, Request][];
  const expired = entries.filter(([, request]) => request.expiresAt <= now).map(([key]) => key);
  if (expired.length) await chrome.storage.session.remove(expired);
  return entries.filter(([, request]) => request.expiresAt > now).map(([, request]) => request);
}

async function revoke(origin: Site) {
  await chrome.storage.local.remove(grantKey(origin));
  await revokeWithdrawals(origin);
  const requests = (await liveRequests()).filter((request) => request.origin === origin);
  await chrome.storage.session.remove(requests.map((request) => pendingKey(request.requestId)));
  await notifyTabs();
}

async function fromApp(request: AppRequest, source: Source): Promise<unknown> {
  switch (request.method) {
    case "accounts": {
      if (!await granted(source.origin)) return [];
      const fixture = await activeFixture();
      if (!fixture) return [account];
      const address = fixture.transfer.wallet;
      return [{ address, publicKey: Array.from(new PublicKey(address).toBytes()), canWithdraw: true }] satisfies Account[];
    }
    case "testTransfer":
    case "withdraw":
    case "withdrawalStatus":
      return withdrawalFromApp(request, source);
    case "disconnect":
      return revoke(source.origin);
    case "connect": {
      if (await granted(source.origin)) return { decision: "approved" };
      const requests = await liveRequests();
      const existing = requests.find((item) => item.decision === "pending" && sameSource(item, source));
      if (existing) return { decision: "pending", requestId: existing.requestId };
      // Cap requests from one site even if it opens multiple tabs.
      if (requests.filter((item) => item.origin === source.origin).length >= 10) {
        throw new Error("Too many open connection requests for this site");
      }
      const pending: Request = {
        ...source, requestId: crypto.randomUUID(), expiresAt: Date.now() + consentLifetime, decision: "pending",
      };
      await chrome.storage.session.set({ [pendingKey(pending.requestId)]: pending });
      return { decision: pending.decision, requestId: pending.requestId };
    }
    case "connectionStatus": {
      const key = pendingKey(request.requestId);
      const pending = (await chrome.storage.session.get(key))[key] as Request | undefined;
      if (!pending || !sameSource(pending, source) || pending.expiresAt <= Date.now()) {
        throw new Error("Connection request expired or was dismissed");
      }
      const decision = pending.decision;
      if (decision !== "pending") await chrome.storage.session.remove(key);
      return { decision };
    }
  }
}

async function fromPopup(message: Record<string, unknown>): Promise<unknown> {
  if (message.method === "status") {
    const active = await liveRequests();
    return {
      requests: active.filter((request) => request.decision === "pending")
        .map(({ requestId, origin }) => ({ requestId, origin })),
      connected: await connectedSites(),
      withdrawals: await pendingWithdrawals(),
    } satisfies PopupState;
  }
  if (isRequestId(message.requestId) && (message.method === "reviewWithdrawal" || message.method === "rejectWithdrawal")) {
    return withdrawalFromPopup(message.requestId, message.method === "reviewWithdrawal");
  }
  if (message.method === "revoke" && isSite(message.origin)) return revoke(message.origin);
  if (message.method === "decide" && isRequestId(message.requestId) && typeof message.approve === "boolean") {
    const key = pendingKey(message.requestId);
    const pending = (await chrome.storage.session.get(key))[key] as Request | undefined;
    if (!pending || pending.decision !== "pending" || pending.expiresAt <= Date.now()) {
      throw new Error("The connection request expired");
    }
    if (message.approve) {
      // Chrome targets the initiating document. A reused or closed tab cannot
      // receive approval intended for the former page.
      if (!await documentAlive(pending)) {
        await chrome.storage.session.remove(key);
        throw new Error("The requesting page is no longer open");
      }
      await chrome.storage.local.set({ [grantKey(pending.origin)]: crypto.randomUUID() });
    }
    await chrome.storage.session.set({
      [key]: { ...pending, decision: message.approve ? "approved" : "rejected" },
    });
    if (message.approve) await notifyTabs();
    return null;
  }
  throw new Error("Unsupported SolQKit popup request");
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (reply: Reply) => void) => {
  if (sender.id !== chrome.runtime.id || !isRecord(message)) return false;
  const work = async () => {
    await trustedStorage;
    if (isAppRequest(message)) {
      const source = getSource(sender);
      if (!isSite(source.origin)) throw new Error("This page is outside the SolQKit demo origins");
      return fromApp(message, source);
    }
    if (isApprovalRequest(message)) {
      const source = getSource(sender);
      if (source.origin !== approvalOrigin || sender.url !== approvalOrigin + "/") {
        throw new Error("This page is outside the LocalNet wallet approval origin");
      }
      return withdrawalFromApproval(message, source);
    }
    if (message.type === "solqkit:popup" && sender.url === chrome.runtime.getURL("popup.html")) {
      return fromPopup(message);
    }
    throw new Error("Unsupported SolQKit message");
  };
  void serial(work).then(
    (value) => sendResponse({ ok: true, value: value ?? null }),
    (error: unknown) => sendResponse({
      ok: false, error: error instanceof Error ? error.message : "SolQKit request failed",
    }),
  );
  return true;
});
