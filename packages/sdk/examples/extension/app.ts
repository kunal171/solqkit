import { getWallets } from "@wallet-standard/app";
import type { SolQKitExtensionWallet } from "../../dist/extension.js";

const connect = document.querySelector<HTMLButtonElement>("#connect")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
const status = document.querySelector<HTMLElement>("#status")!;
const account = document.querySelector<HTMLElement>("#account")!;
document.querySelector<HTMLElement>("#origin")!.textContent = location.origin;

let wallet: SolQKitExtensionWallet | undefined;
let busy = false;
let message = "";

function render() {
  const address = wallet?.accounts[0]?.address;
  account.textContent = address ?? "";
  connect.disabled = busy || !wallet || Boolean(address);
  disconnect.disabled = busy || !address;
  status.textContent = message || (address ? "Connected to SolQKit" : "SolQKit is available");
}

const wallets = getWallets();
function discover() {
  if (wallet) return;
  const candidate = wallets.get().find(({ name, features }) => name === "SolQKit"
    && "standard:connect" in features && "standard:disconnect" in features && "standard:events" in features);
  if (!candidate) return;
  wallet = candidate as SolQKitExtensionWallet;
  wallet.features["standard:events"].on("change", () => render());
  render();
}
wallets.on("register", discover);
discover();

async function run(action: () => Promise<unknown>, pending: string) {
  busy = true;
  message = pending;
  render();
  try {
    await action();
    message = "";
  } catch (error) {
    message = error instanceof Error ? error.message : "SolQKit could not complete the request";
  } finally {
    busy = false;
    render();
  }
}

connect.onclick = () => wallet && run(
  wallet.features["standard:connect"].connect, "Open SolQKit to approve this site.",
);
disconnect.onclick = () => wallet && run(
  wallet.features["standard:disconnect"].disconnect, "Disconnecting…",
);
