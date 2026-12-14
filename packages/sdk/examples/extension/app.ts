import { getWallets } from "@wallet-standard/app";
import type { SolQKitExtensionWallet } from "../../dist/extension.js";
import type { TestTransfer } from "./protocol.js";
import { request } from "./transport.js";

const connect = document.querySelector<HTMLButtonElement>("#connect")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
const status = document.querySelector<HTMLElement>("#status")!;
const withdrawalForm = document.querySelector<HTMLFormElement>("#withdrawal-form")!;
const requestWithdrawal = document.querySelector<HTMLButtonElement>("#request-withdrawal")!;
const amount = document.querySelector<HTMLInputElement>("#amount")!;
const receipt = document.querySelector<HTMLElement>("#receipt")!;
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
  withdrawalForm.hidden = !address || !wallet?.features["solqkit:withdraw"];
  requestWithdrawal.disabled = amount.disabled = busy;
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

withdrawalForm.onsubmit = (event) => {
  event.preventDefault();
  const withdraw = wallet?.features["solqkit:withdraw"]?.withdraw;
  if (!withdraw || busy) return;
  const value = amount.value;
  receipt.textContent = "";
  void run(async () => {
    if (!/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > (1n << 64n) - 1n) {
      throw new Error("Enter a positive token amount in base units");
    }
    const fixture = await request<TestTransfer | null>({ type: "solqkit:app", method: "testTransfer" });
    if (!fixture) throw new Error("Link the extension from an open LocalNet wallet with Falcon enabled");
    const { signature } = await withdraw({ ...fixture, amount: value });
    receipt.textContent = signature;
  }, "Open SolQKit to review this withdrawal.");
};
