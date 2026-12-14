import allowedOrigins from "./origins.json" with { type: "json" };

export const origins: readonly string[] = allowedOrigins;
export const chain = "solana:localnet";
export const consentLifetime = 90_000;

export type Site = (typeof origins)[number];
export type Account = { address: string; publicKey: number[] };
export type Reply = { ok: true; value: unknown } | { ok: false; error: string };
export type AppRequest =
  | { type: "solqkit:app"; method: "accounts" | "connect" | "disconnect" }
  | { type: "solqkit:app"; method: "connectionStatus"; requestId: string };
export type Decision = "pending" | "approved" | "rejected";
export type PopupState = {
  requests: { requestId: string; origin: Site }[];
  connected: Site[];
};

export function isSite(value: unknown): value is Site {
  return origins.some((origin) => value === origin);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isRequestId(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

export function isAppRequest(value: unknown): value is AppRequest {
  if (!isRecord(value) || value.type !== "solqkit:app") return false;
  return value.method === "accounts" || value.method === "connect" || value.method === "disconnect"
    || (value.method === "connectionStatus" && isRequestId(value.requestId));
}
