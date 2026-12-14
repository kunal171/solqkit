import type { PopupState, Reply } from "./protocol.js";

const requests = document.querySelector<HTMLElement>("#requests")!;
const withdrawals = document.querySelector<HTMLElement>("#withdrawals")!;
const connected = document.querySelector<HTMLElement>("#connected")!;
const status = document.querySelector<HTMLElement>("#status")!;

async function send<T>(request: Record<string, unknown>) {
  const reply: Reply = await chrome.runtime.sendMessage({ type: "solqkit:popup", ...request });
  if (!reply.ok) throw new Error(reply.error);
  return reply.value as T;
}

function control(label: string, site: string, message: Record<string, unknown>) {
  const button = document.createElement("button");
  button.textContent = label;
  button.setAttribute("aria-label", `${label} ${site}`);
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "";
    try {
      await send(message);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The request failed";
    } finally {
      await refresh();
      button.disabled = false;
    }
  };
  return button;
}

function row(origin: string, ...buttons: HTMLButtonElement[]) {
  const group = document.createElement("div");
  group.className = "row";
  const name = document.createElement("span");
  name.textContent = origin;
  group.append(name, ...buttons);
  return group;
}

let version = 0;
async function refresh() {
  const read = ++version;
  try {
    const list = await send<PopupState>({ method: "status" });
    if (read !== version) return;
    requests.replaceChildren(...(list.requests.length ? list.requests.map(({ origin, requestId }) => row(
      origin,
      control("Connect", origin, { method: "decide", requestId, approve: true }),
      control("Reject", origin, { method: "decide", requestId, approve: false }),
    )) : ["No pending requests"]));
    withdrawals.replaceChildren(...(list.withdrawals.length ? list.withdrawals.map(({ origin, requestId }) => row(
      origin,
      control("Review withdrawal", origin, { method: "reviewWithdrawal", requestId }),
      control("Decline withdrawal", origin, { method: "rejectWithdrawal", requestId }),
    )) : ["No pending withdrawals"]));
    connected.replaceChildren(...(list.connected.length ? list.connected.map((origin) => row(
      origin, control("Revoke", origin, { method: "revoke", origin }),
    )) : ["No connected sites"]));
  } catch (error) {
    if (read === version) status.textContent = error instanceof Error ? error.message : "Could not load sites";
  }
}

chrome.storage.onChanged.addListener(() => { void refresh(); });
void refresh();
