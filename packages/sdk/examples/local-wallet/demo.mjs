import { falcon512 } from "@noble/post-quantum/falcon.js";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  createWalletCredential, enableHybridWallet, enrollWallet, passkeyApprover, solqkitProgram, withdrawSplTokens,
} from "../../dist/index.js";
import { programId, rpcUrl, rpId } from "./config.mjs";
import { setupExtensionApproval } from "./extension-approval.mjs";
import { startHotTokens } from "./hot-tokens.mjs";
import { startTabs } from "./tabs.mjs";
import { tokenDecimals } from "./test-mint.mjs";
import { createTestTokens } from "./test-tokens.mjs";
import { renderTokenReview, startTokenReview, text, tokenReview } from "./token-review.mjs";

// Anchor's Borsh layouts expect Buffer when the browser bundler omits it.
globalThis.Buffer ??= Buffer;

const connection = new Connection(rpcUrl, "confirmed");
const program = solqkitProgram(connection, new PublicKey(programId));
const create = document.querySelector("#create");
const enable = document.querySelector("#enable");
const prepare = document.querySelector("#review-withdrawal");
const withdraw = document.querySelector("#withdraw");
const amountInput = document.querySelector("#amount");
const withdrawalPanel = document.querySelector("#withdrawal");
const reviewDetails = document.querySelector("#withdrawal-details");
const reviewMarketLabel = document.querySelector("#withdrawal-market-label");
const reviewMarket = document.querySelector("#withdrawal-market");
const status = document.querySelector("#status");
const balance = document.querySelector("#balance");
const policy = document.querySelector("#policy");
const receipt = document.querySelector("#receipt");
let wallet;
let signer;
let enabled = false;
let withdrawn = false;
let busy = false;
let review;

const openTokenReview = startTokenReview();
const updateHotVisibility = startHotTokens((mint) => {
  document.querySelector("#token-tab").click();
  openTokenReview(mint);
});
startTabs(updateHotVisibility);

const refreshExtension = setupExtensionApproval({
  handle,
  getWallet() {
    if (!wallet || !enabled || !signer) throw new Error("Enable Falcon on the LocalNet test wallet first");
    return { ...wallet, signer };
  },
  async confirmed(signature, origin) {
    receipt.textContent = signature;
    status.textContent = `Dual-approved withdrawal for ${origin} confirmed.`;
    try {
      balance.textContent = (await connection.getTokenAccountBalance(wallet.tokens.destination)).value.uiAmountString;
    } catch {
      balance.textContent = "Unavailable";
    }
  },
  report(message) { status.textContent = message; },
});

function refreshButtons() {
  create.disabled = busy || Boolean(wallet);
  enable.disabled = busy || !wallet || enabled;
  amountInput.disabled = busy || !enabled || withdrawn;
  prepare.disabled = amountInput.disabled;
  withdraw.disabled = busy || !review || withdrawn;
  refreshExtension(busy, enabled);
}

function handle(button, operation) {
  button.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    refreshButtons();
    delete status.dataset.error;
    status.textContent = "Waiting for approval and confirmation…";
    try {
      await operation();
    } catch (error) {
      status.dataset.error = "true";
      status.textContent = error.message;
      console.error(error);
    } finally {
      busy = false;
      refreshButtons();
    }
  });
}

function amountAtoms() {
  const value = amountInput.value.trim();
  if (!/^(0|[1-9]\d{0,13})(?:\.\d{1,6})?$/.test(value)) {
    throw new Error("Enter a positive token amount with up to six decimal places.");
  }
  const [units, fraction = ""] = value.split(".");
  const atoms = BigInt(units + fraction.padEnd(tokenDecimals, "0"));
  if (atoms === 0n) throw new Error("Withdrawal amount must be positive.");
  return atoms;
}

function clearReview() {
  review = undefined;
  withdrawalPanel.hidden = true;
  refreshButtons();
}

amountInput.addEventListener("input", clearReview);

/** Creates an in-memory signer for the local fixture's test assets. */
function createFalconSigner() {
  const { publicKey, secretKey } = falcon512.keygen();
  return {
    publicKey,
    async sign(message) {
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const signature = falcon512.sign(message, secretKey);
        if (signature[0] !== 0x39) throw new Error("Expected a compressed Falcon-512 signature");
        // The verifier accepts the compressed signature followed by zero padding.
        if (signature.length <= 666) {
          const wire = new Uint8Array(666);
          wire.set(signature);
          return wire;
        }
      }
      throw new Error("Falcon signature did not fit the Solana verifier format");
    },
  };
}

handle(create, async () => {
  const payer = Keypair.generate();
  const funds = await connection.requestAirdrop(payer.publicKey, 1_000_000_000);
  const recent = await connection.getLatestBlockhash("confirmed");
  const funded = await connection.confirmTransaction({ ...recent, signature: funds }, "confirmed");
  if (funded.value.err) throw new Error("The local faucet rejected the airdrop");

  const credential = await createWalletCredential({
    rpId,
    rpName: "SolQKit",
    user: { handle: crypto.getRandomValues(new Uint8Array(32)), name: "local-demo", displayName: "Local demo" },
  });
  const workflow = {
    program,
    payer: payer.publicKey,
    approve: passkeyApprover(credential, rpId),
    submit: (instructions) => sendAndConfirmTransaction(connection, new Transaction().add(...instructions), [payer]),
  };
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const addresses = await enrollWallet(workflow, salt, credential.publicKey);
  const tokens = await createTestTokens(connection, payer, addresses.authority);
  wallet = { workflow, address: addresses.wallet, tokens };
  document.querySelector("#wallet").textContent = wallet.address.toBase58();
  policy.textContent = "Passkey";
  balance.textContent = (await connection.getTokenAccountBalance(tokens.destination)).value.uiAmountString;
  status.textContent = "Wallet enrolled and funded with local test tokens.";
});

handle(enable, async () => {
  signer ??= createFalconSigner();
  await enableHybridWallet(wallet.workflow, wallet.address, signer);
  enabled = true;
  policy.textContent = "Passkey + Falcon-512";
  status.textContent = "Hybrid approval is active.";
});

handle(prepare, async () => {
  clearReview();
  const { mint, recipient, source, destination, mirrored } = wallet.tokens;
  const amount = amountAtoms();
  const { value: sourceBalance } = await connection.getTokenAccountBalance(source);
  if (amount > BigInt(sourceBalance.amount)) throw new Error("The test wallet has insufficient tokens.");
  // Capture the exact transfer fields for the SDK call after user review.
  const intent = Object.freeze({ wallet: wallet.address, mint, recipient, source, destination, amount });
  const digits = intent.amount.toString().padStart(tokenDecimals + 1, "0");
  const normalized = `${digits.slice(0, -tokenDecimals)}.${digits.slice(-tokenDecimals)}`.replace(/\.?0+$/, "");
  const details = [
    ["Amount", `${normalized} test tokens`],
    ["Mint", intent.mint.toBase58()],
    ["Recipient", intent.recipient.toBase58()],
    ["Destination account", intent.destination.toBase58()],
  ];
  reviewDetails.replaceChildren(...details.map(([key, value]) => {
    const detail = document.createElement("div");
    detail.append(text("dt", key), text("dd", value, "address"));
    return detail;
  }));
  reviewMarketLabel.textContent = mirrored
    ? "Mainnet market reference for this mint address. The LocalNet test tokens have no USD value."
    : "This LocalNet test mint has no mainnet market data.";
  reviewMarket.hidden = !mirrored;
  reviewMarket.replaceChildren();
  if (mirrored) {
    try {
      const data = await tokenReview(intent.mint.toBase58());
      if (data.mint !== intent.mint.toBase58()) throw new Error("Market data is for a different mint.");
      renderTokenReview(reviewMarket, data, { showMint: false });
    } catch {
      reviewMarket.replaceChildren(text("p", "Mainnet reference data is unavailable."));
    }
  }
  review = intent;
  withdrawalPanel.hidden = false;
  status.textContent = "Review the mint, recipient and amount before approving.";
});

handle(withdraw, async () => {
  const intent = review;
  if (!intent || intent.amount !== amountAtoms()) {
    clearReview();
    throw new Error("Review the current transfer before approving it.");
  }
  const signature = await withdrawSplTokens(wallet.workflow, intent, signer);
  withdrawn = true;
  balance.textContent = (await connection.getTokenAccountBalance(wallet.tokens.destination)).value.uiAmountString;
  receipt.textContent = signature;
  status.textContent = "Dual-approved withdrawal confirmed.";
});
