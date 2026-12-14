import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  createWalletCredential, enableHybridWallet, enrollWallet, passkeyApprover, solqkitProgram, withdrawSplTokens,
} from "../../dist/index.js";
import { cluster, origin, programId, rpcUrl, rpId, wsUrl } from "./config.mjs";
import { devnetSubmission } from "./devnet-submit.mjs";
import { setupExtensionApproval } from "./extension-approval.mjs";
import { startHotTokens } from "./hot-tokens.mjs";
import { startTabs } from "./tabs.mjs";
import { tokenDecimals } from "./test-mint.mjs";
import { createTestTokens } from "./test-tokens.mjs";
import { loadBackup, prepareBackup, restoreBackup, saveBackup } from "./wallet-backup.mjs";
import { renderTokenReview, startTokenReview, text, tokenReview } from "./token-review.mjs";

// Anchor's Borsh layouts expect Buffer when the browser bundler omits it.
globalThis.Buffer ??= Buffer;

const connection = new Connection(rpcUrl, { commitment: "confirmed", wsEndpoint: wsUrl });
const networkName = cluster === "devnet" ? "Devnet" : "LocalNet";
const devnetSlot = `solqkit:devnet:${programId}:pending-transaction`;
const devnet = cluster === "devnet"
  ? devnetSubmission(connection, localStorage, devnetSlot, (work) => navigator.locks.request(devnetSlot, work))
  : null;
const checkReceipt = document.querySelector("#check-devnet-receipt");
let devnetPayer;
if (devnet) {
  document.querySelector("#wallet-title").textContent = "Devnet test wallet";
  document.querySelector("#devnet-receipt").hidden = false;
  document.querySelector("#extension-section").hidden = true;
}
const program = solqkitProgram(connection, new PublicKey(programId));
const create = document.querySelector("#create");
const enable = document.querySelector("#enable");
const backupSetup = document.querySelector("#backup-setup");
const backupPassphrase = document.querySelector("#backup-passphrase");
const confirmPassphrase = document.querySelector("#confirm-passphrase");
const backupFile = document.querySelector("#backup-file");
const restorePassphrase = document.querySelector("#restore-passphrase");
const restore = document.querySelector("#restore");
const backupRestore = document.querySelector("#backup-restore");
const exportBackup = document.querySelector("#export-backup");
let savedBackup = loadBackup();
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
  checkReceipt.disabled = busy;
  create.disabled = busy || Boolean(wallet) || Boolean(savedBackup);
  backupSetup.hidden = !wallet || Boolean(signer);
  backupPassphrase.disabled = confirmPassphrase.disabled = busy;
  backupRestore.hidden = Boolean(wallet);
  restorePassphrase.disabled = backupFile.disabled = restore.disabled = busy;
  exportBackup.disabled = busy || !savedBackup;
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

/** Devnet uses a separately funded test payer to avoid public faucet rate limits. */
async function fundedPayer() {
  if (location.origin !== origin) throw new Error(`Open the wallet at its configured passkey origin ${origin}`);
  if (devnet) {
    devnetPayer ??= Keypair.generate();
    if (await connection.getBalance(devnetPayer.publicKey, "confirmed") < 50_000_000) {
      throw new Error(`Fund this test fee payer with 0.05 Devnet SOL and keep the tab open. ${devnetPayer.publicKey.toBase58()}`);
    }
    return devnetPayer;
  }
  const payer = Keypair.generate();
  const signature = await connection.requestAirdrop(payer.publicKey, 1_000_000_000);
  const recent = await connection.getLatestBlockhash("confirmed");
  const funded = await connection.confirmTransaction({ ...recent, signature }, "confirmed");
  if (funded.value.err) throw new Error("The local faucet rejected the airdrop");
  return payer;
}

function submitTransaction(transaction, signers) {
  return devnet
    ? devnet.submit(transaction, signers)
    : sendAndConfirmTransaction(connection, transaction, signers);
}

function walletWorkflow(payer, credential) {
  return {
    program,
    payer: payer.publicKey,
    approve: passkeyApprover(credential, rpId),
    submit: (instructions) => submitTransaction(new Transaction().add(...instructions), [payer]),
  };
}

async function showWallet() {
  document.querySelector("#wallet").textContent = wallet.address.toBase58();
  policy.textContent = enabled ? "Passkey + Falcon-512" : "Passkey";
  try {
    balance.textContent = (await connection.getTokenAccountBalance(wallet.tokens.destination)).value.uiAmountString;
  } catch {
    balance.textContent = "Unavailable";
  }
}

handle(create, async () => {
  const payer = await fundedPayer();
  const credential = await createWalletCredential({
    rpId,
    rpName: "SolQKit",
    user: { handle: crypto.getRandomValues(new Uint8Array(32)), name: "local-demo", displayName: "Local demo" },
  });
  const workflow = walletWorkflow(payer, credential);
  const enrollmentSalt = crypto.getRandomValues(new Uint8Array(32));
  const addresses = await enrollWallet(workflow, enrollmentSalt, credential.publicKey);
  const tokens = await createTestTokens(connection, payer, addresses.authority, submitTransaction);
  wallet = { workflow, address: addresses.wallet, tokens, credential, enrollmentSalt };
  await showWallet();
  status.textContent = "Wallet enrolled and funded with local test tokens.";
});

handle(enable, async () => {
  if (!signer) {
    const passphrase = backupPassphrase.value;
    const confirmation = confirmPassphrase.value;
    backupPassphrase.value = confirmPassphrase.value = "";
    if (passphrase !== confirmation) throw new Error("The backup passphrases do not match.");
    const prepared = await prepareBackup(wallet, passphrase);
    savedBackup = prepared.backup;
    signer = prepared.signer;
  }
  await enableHybridWallet(wallet.workflow, wallet.address, signer);
  enabled = true;
  await showWallet();
  status.textContent = "Hybrid approval is active.";
});

handle(checkReceipt, async () => {
  const receiptState = await devnet.reconcile();
  if (!receiptState) {
    status.textContent = "No previous transaction to check.";
    return;
  }
  const { state, signature } = receiptState;
  receipt.textContent = signature;
  status.textContent = `Previous Devnet transaction: ${state}.`;
  if (wallet) await showWallet();
});

handle(restore, async () => {
  if (location.origin !== origin) throw new Error(`Open the wallet at its configured passkey origin ${origin}`);
  const file = backupFile.files[0];
  const passphrase = restorePassphrase.value;
  restorePassphrase.value = "";
  if (file?.size > 16_384) throw new Error("The backup file is too large.");
  const backup = file ? await file.text() : savedBackup;
  if (!backup) throw new Error("Choose a SolQKit encrypted backup file.");
  if (file && savedBackup && savedBackup !== backup) {
    throw new Error("This browser already has a saved backup. Export it and use a fresh profile to import another.");
  }
  const restored = await restoreBackup(program, backup, passphrase);
  const payer = await fundedPayer();
  saveBackup(backup);
  savedBackup = backup;
  const { signer: restoredSigner, enabled: alreadyEnabled, ...restoredWallet } = restored;
  wallet = { ...restoredWallet, workflow: walletWorkflow(payer, restored.credential) };
  signer = restoredSigner;
  enabled = alreadyEnabled;
  backupFile.value = "";
  await showWallet();
  status.textContent = "Wallet restored. Use the original passkey to approve withdrawals.";
});

exportBackup.onclick = () => {
  if (!savedBackup) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([savedBackup], { type: "application/json" }));
  link.download = "solqkit-falcon-backup.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

refreshButtons();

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
    : `This ${networkName} test mint has no mainnet market data.`;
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
