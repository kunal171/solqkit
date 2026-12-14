import { isSite, origins, type Site } from "./protocol.js";

/** Identity of the top-level document, supplied by Chrome rather than the page. */
export type Source = { origin: string; tabId: number; documentId: string };

export function getSource(sender: chrome.runtime.MessageSender): Source {
  const { origin, tab, documentId, frameId, documentLifecycle } = sender;
  if (!origin || tab?.id === undefined || !documentId || frameId !== 0 || documentLifecycle !== "active") {
    throw new Error("SolQKit requires an active top-level page");
  }
  return { origin, tabId: tab.id, documentId };
}

export function sameSource(left: Source, right: Source) {
  return left.origin === right.origin && left.tabId === right.tabId && left.documentId === right.documentId;
}

export async function documentAlive({ tabId, documentId }: Source) {
  return await chrome.tabs.sendMessage(tabId, { type: "solqkit:ping" }, { documentId }).catch(() => false) === true;
}

export const grantKey = (origin: Site) => `site:${origin}`;

/** A new connection grant has a new identity, even for the same origin. */
export async function siteGrant(origin: string): Promise<string | null> {
  if (!isSite(origin)) return null;
  const key = grantKey(origin);
  const value: unknown = (await chrome.storage.local.get(key))[key];
  // The connection-only demo stored a boolean grant.
  return value === true ? "legacy" : typeof value === "string" ? value : null;
}

export async function granted(origin: string) {
  return await siteGrant(origin) !== null;
}

/** Public account changes carry no data. Each site reads its own grant. */
export async function notifyTabs() {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.flatMap(({ id }) =>
    id === undefined ? [] : [chrome.tabs.sendMessage(id, { type: "solqkit:accountsChanged" })]));
}

export async function connectedSites() {
  const connected = await Promise.all(origins.map(async (origin) => await granted(origin) ? origin : null));
  return connected.filter((origin) => origin !== null);
}
