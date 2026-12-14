import { PublicKey } from "@solana/web3.js";
import { documentAlive, notifyTabs, sameSource, siteGrant, type Source } from "./browser.js";
import {
  consentLifetime, type ApprovalRequest, type TestTransfer, type WithdrawalRequest,
  type WithdrawalResult, type WithdrawalReview,
} from "./protocol.js";

type Fixture = Source & { transfer: TestTransfer };
type Stage = "reviewing" | "authorizing" | WithdrawalResult["decision"];

/** The worker owns the immutable transfer and its originating and approving documents. */
type Request = Source & WithdrawalReview & {
  fixture: Fixture;
  grant: string;
  expiresAt: number;
  stage: Stage;
  signature?: string;
  revoked?: boolean;
};

const fixtureKey = "withdrawal:fixture";
const requestKey = (id: string) => `withdrawal:request:${id}`;
const resultLifetime = 5 * 60_000;

async function get<T>(key: string): Promise<T | undefined> {
  return (await chrome.storage.session.get(key))[key] as T | undefined;
}

async function save(request: Request) {
  await chrome.storage.session.set({ [requestKey(request.requestId)]: request });
}

async function read(requestId: string) {
  const request = await get<Request>(requestKey(requestId));
  if (!request || request.expiresAt + resultLifetime <= Date.now()) throw new Error("Withdrawal request expired");
  return request;
}

async function liveRequests() {
  const items = Object.entries(await chrome.storage.session.get(null))
    .filter(([key]) => key.startsWith("withdrawal:request:")) as [string, Request][];
  const expired = items.filter(([, request]) => request.expiresAt + resultLifetime <= Date.now());
  if (expired.length) await chrome.storage.session.remove(expired.map(([key]) => key));
  return items.filter(([, request]) => request.expiresAt > Date.now()).map(([, request]) => request);
}

function sameTransfer(left: TestTransfer, right: TestTransfer) {
  return left.chain === right.chain && left.wallet === right.wallet && left.mint === right.mint
    && left.source === right.source && left.recipient === right.recipient && left.destination === right.destination;
}

export async function activeFixture() {
  const fixture = await get<Fixture>(fixtureKey);
  if (fixture && await documentAlive(fixture)) return fixture;
  return undefined;
}

/** Recheck consent and both exact documents at review and on each submit. */
async function requireLive(request: Request) {
  if (request.expiresAt <= Date.now()) throw new Error("Withdrawal request expired");
  if (request.revoked || await siteGrant(request.origin) !== request.grant || !await documentAlive(request)) {
    throw new Error("The requesting site disconnected or closed");
  }
  const fixture = await activeFixture();
  if (!fixture || !sameSource(fixture, request.fixture) || !sameTransfer(fixture.transfer, request.transfer)) {
    throw new Error("The LocalNet wallet changed or closed");
  }
  if (request.expiresAt <= Date.now()) throw new Error("Withdrawal request expired");
}

function result(request: Request): WithdrawalResult {
  if (request.stage === "confirmed" && request.signature) return { decision: "confirmed", signature: request.signature };
  if (request.stage === "rejected" || request.stage === "failed" || request.stage === "submitting") {
    return { decision: request.stage };
  }
  if (request.expiresAt <= Date.now()) throw new Error("Withdrawal request expired");
  return { decision: "pending" };
}

export async function withdrawalFromApp(message: WithdrawalRequest, source: Source) {
  const grant = await siteGrant(source.origin);
  if (!grant) throw new Error("Connect this site before requesting a withdrawal");
  if (message.method === "testTransfer") return (await activeFixture())?.transfer ?? null;
  if (message.method === "withdrawalStatus") {
    const request = await read(message.requestId);
    if (!sameSource(request, source) || request.grant !== grant) {
      throw new Error("Withdrawal request belongs to another page or connection");
    }
    return result(request);
  }

  const { requestId, transfer, expiresAt } = message;
  const existing = await get<Request>(requestKey(requestId));
  if (existing) {
    if (!sameSource(existing, source) || existing.grant !== grant || !sameTransfer(existing.transfer, transfer)
      || existing.transfer.amount !== transfer.amount || existing.expiresAt !== expiresAt) {
      throw new Error("Withdrawal request ID is already in use");
    }
    return result(existing);
  }
  const now = Date.now();
  if (expiresAt <= now || expiresAt > now + consentLifetime) throw new Error("Invalid withdrawal expiry");
  const fixture = await activeFixture();
  if (!fixture || !sameTransfer(fixture.transfer, transfer)) {
    throw new Error("Withdrawal must use the active LocalNet test wallet and its test token accounts");
  }
  const requests = await liveRequests();
  if (requests.some((request) => sameSource(request, source)
    && ["pending", "reviewing", "authorizing", "submitting"].includes(request.stage))) {
    throw new Error("This page already has an open withdrawal request");
  }
  if (requests.filter((request) => request.origin === source.origin).length >= 10) {
    throw new Error("Too many recent withdrawals for this site");
  }
  await save({
    ...source, fixture, grant, requestId, transfer: { ...fixture.transfer, amount: transfer.amount },
    expiresAt, stage: "pending",
  });
  return { decision: "pending" } satisfies WithdrawalResult;
}

/** Disconnect permanently invalidates unresolved requests, even after reconnection. */
export async function revokeWithdrawals(origin: string) {
  const requests = (await liveRequests()).filter((request) => request.origin === origin);
  for (const request of requests) {
    if (request.stage === "submitting") await save({ ...request, revoked: true });
    if (["pending", "reviewing", "authorizing"].includes(request.stage)) {
      await save({ ...request, stage: "rejected" });
    }
  }
}

export async function pendingWithdrawals() {
  return (await liveRequests())
    .filter(({ stage }) => stage === "pending" || stage === "reviewing")
    .map(({ requestId, origin }) => ({ requestId, origin }));
}

export async function withdrawalFromPopup(requestId: string, approve: boolean) {
  const request = await read(requestId);
  if (request.stage !== "pending" && request.stage !== "reviewing") throw new Error("Withdrawal is no longer pending");
  if (!approve) return save({ ...request, stage: "rejected" });
  await requireLive(request);
  // Only one review may occupy the wallet tab at a time.
  const active = (await liveRequests()).some((item) => item.requestId !== requestId
    && sameSource(item.fixture, request.fixture)
    && ["reviewing", "authorizing", "submitting"].includes(item.stage));
  if (active) throw new Error("Finish the open withdrawal review first");
  const { tabId, documentId } = request.fixture;
  await save({ ...request, stage: "reviewing" });
  try {
    await chrome.tabs.sendMessage(tabId, { type: "solqkit:reviewWithdrawal", requestId }, { documentId });
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  } catch (error) {
    await save({ ...request, stage: "pending" });
    throw error;
  }
}

export async function withdrawalFromApproval(message: ApprovalRequest, source: Source) {
  if (message.method === "register") {
    const { chain, wallet, mint, source: tokenSource, recipient, destination } = message.transfer;
    const transfer = { chain, wallet, mint, source: tokenSource, recipient, destination };
    // Registration comes from the wallet origin, but still check canonical addresses.
    for (const value of [transfer.wallet, transfer.mint, transfer.source, transfer.recipient, transfer.destination]) {
      if (new PublicKey(value).toBase58() !== value) throw new Error("Invalid test transfer address");
    }
    const fixture = await activeFixture();
    if (fixture && !sameSource(fixture, source)) throw new Error("Close the other LocalNet wallet tab first");
    await chrome.storage.session.set({ [fixtureKey]: { ...source, transfer } satisfies Fixture });
    return notifyTabs();
  }
  const request = await read(message.requestId);
  if (!sameSource(request.fixture, source)) throw new Error("Withdrawal belongs to another wallet tab");

  // A confirmed submit may finish after expiry or revocation. Keep its receipt
  // without giving any other document a way to approve or retry the transfer.
  if (message.method === "confirm" && request.stage === "submitting") {
    return save({ ...request, stage: "confirmed", signature: message.signature });
  }
  if (message.method === "fail" && (request.stage === "authorizing" || request.stage === "submitting")) {
    return save({ ...request, stage: "failed" });
  }
  if (message.method === "reject" && request.stage === "reviewing") return save({ ...request, stage: "rejected" });

  await requireLive(request);
  if (message.method === "submit" && (request.stage === "authorizing" || request.stage === "submitting")) {
    return save({ ...request, stage: "submitting" });
  }
  if (request.stage !== "reviewing") throw new Error("Withdrawal is no longer awaiting review");
  if (message.method === "read") {
    const { requestId, origin, transfer } = request;
    return { requestId, origin, transfer } satisfies WithdrawalReview;
  }
  if (message.method === "claim") return save({ ...request, stage: "authorizing" });
  throw new Error("Invalid withdrawal state");
}
