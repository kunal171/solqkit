import type { ExtensionWithdrawal } from "../../dist/extension.js";
import approvalOrigin from "../local-wallet/origin.json" with { type: "json" };
import allowedOrigins from "./origins.json" with { type: "json" };

export { approvalOrigin };
export const origins: readonly string[] = allowedOrigins;
export const chain = "solana:localnet";
export const consentLifetime = 90_000;

export type Site = (typeof origins)[number];
export type Account = { address: string; publicKey: number[]; canWithdraw?: boolean };
export type Reply = { ok: true; value: unknown } | { ok: false; error: string; unavailable?: true };
export type TestTransfer = Omit<ExtensionWithdrawal, "amount">;

export type WithdrawalRequest =
  | { type: "solqkit:app"; method: "testTransfer" }
  | { type: "solqkit:app"; method: "withdraw"; requestId: string; expiresAt: number; transfer: ExtensionWithdrawal }
  | { type: "solqkit:app"; method: "withdrawalStatus"; requestId: string };

export type ApprovalRequest =
  | { type: "solqkit:approval"; method: "register"; transfer: TestTransfer }
  | { type: "solqkit:approval"; method: "read" | "claim" | "submit" | "fail" | "reject"; requestId: string }
  | { type: "solqkit:approval"; method: "confirm"; requestId: string; signature: string };

export type WithdrawalReview = { origin: string; requestId: string; transfer: ExtensionWithdrawal };

export type WithdrawalResult =
  | { decision: "pending" | "submitting" | "rejected" | "failed" }
  | { decision: "confirmed"; signature: string };

export type AppRequest =
  | { type: "solqkit:app"; method: "accounts" | "connect" | "disconnect" }
  | { type: "solqkit:app"; method: "connectionStatus"; requestId: string }
  | WithdrawalRequest;
export type Decision = "pending" | "approved" | "rejected";
export type PopupState = {
  requests: { requestId: string; origin: Site }[];
  connected: Site[];
  withdrawals: { requestId: string; origin: string }[];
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

export function isBase58(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max
    && /^[1-9A-HJ-NP-Za-km-z]+$/.test(value);
}

export function isTestTransfer(value: unknown): value is TestTransfer {
  if (!isRecord(value) || value.chain !== chain) return false;
  return ["wallet", "mint", "source", "recipient", "destination"].every((key) => isBase58(value[key], 32, 44))
    && value.source !== value.destination;
}

function isWithdrawal(value: unknown): value is ExtensionWithdrawal {
  if (!isRecord(value) || typeof value.amount !== "string" || !/^[1-9][0-9]{0,19}$/.test(value.amount)) return false;
  const amount = BigInt(value.amount);
  return isTestTransfer(value) && amount <= (1n << 64n) - 1n;
}

export function isApprovalRequest(value: unknown): value is ApprovalRequest {
  if (!isRecord(value) || value.type !== "solqkit:approval") return false;
  if (value.method === "register") return isTestTransfer(value.transfer);
  if (!isRequestId(value.requestId)) return false;
  if (value.method === "confirm") return isBase58(value.signature, 64, 88);
  return value.method === "read" || value.method === "claim" || value.method === "submit"
    || value.method === "fail" || value.method === "reject";
}

export function isAppRequest(value: unknown): value is AppRequest {
  if (!isRecord(value) || value.type !== "solqkit:app") return false;
  return value.method === "accounts" || value.method === "connect" || value.method === "disconnect"
    || value.method === "testTransfer"
    || ((value.method === "connectionStatus" || value.method === "withdrawalStatus") && isRequestId(value.requestId))
    || (value.method === "withdraw" && isRequestId(value.requestId)
      && typeof value.expiresAt === "number" && Number.isSafeInteger(value.expiresAt) && isWithdrawal(value.transfer));
}
