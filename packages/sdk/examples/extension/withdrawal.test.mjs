import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PublicKey } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { enableTestPasskey, startTestValidator } from "../local-wallet/browser-fixture.mjs";
import { origin as walletOrigin } from "../local-wallet/config.mjs";
import { createMarketApi } from "../local-wallet/market-api.mjs";
import { liquidMint, mockMarketFetch } from "../local-wallet/market-fixture.mjs";
import { serveDemo } from "../local-wallet/serve.mjs";
import { buildExtension, serveApps } from "./demo.mjs";

async function textIs(page, selector, expected) {
  await page.waitForFunction(({ selector, expected }) =>
    document.querySelector(selector)?.textContent === expected, { selector, expected }, { timeout: 15_000 });
}

/** Exercises the same bridge used by the Wallet Standard connector. */
function sendApp(page, data) {
  return page.evaluate((message) => new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(new Error("Extension bridge did not respond"));
    }, 5000);
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin
        || event.data?.type !== "solqkit:response" || event.data.id !== id) return;
      window.removeEventListener("message", receive);
      clearTimeout(timer);
      resolve(event.data.reply);
    }
    window.addEventListener("message", receive);
    window.postMessage({ type: "solqkit:request", id, request: { type: "solqkit:app", ...message } }, location.origin);
  }), data);
}

/** Stop just the loaded worker. Its session storage stays alive in Chromium. */
async function restartWorker(popup, worker) {
  const cdp = await popup.context().newCDPSession(popup);
  try {
    const version = new Promise((resolve) => {
      cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
        const match = versions.find((item) => item.scriptURL === worker.url() && item.runningStatus === "running");
        if (match) resolve(match.versionId);
      });
    });
    await cdp.send("ServiceWorker.enable");
    const versionId = await Promise.race([
      version,
      delay(5000, undefined, { ref: false }).then(() => { throw new Error("Could not find running extension worker"); }),
    ]);
    const stopped = new Promise((resolve) => {
      cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
        if (versions.some((item) => item.versionId === versionId && item.runningStatus === "stopped")) resolve();
      });
    });
    await cdp.send("ServiceWorker.stopWorker", { versionId });
    await Promise.race([
      stopped,
      delay(5000, undefined, { ref: false }).then(() => { throw new Error("The extension worker did not stop"); }),
    ]);
  } finally {
    await cdp.detach();
  }
}

test("the Chrome extension returns a confirmed hybrid LocalNet withdrawal receipt", { timeout: 120_000 }, async (t) => {
  const rpc = await startTestValidator(t);
  const directory = await mkdtemp(join(tmpdir(), "solqkit-extension-withdrawal-"));
  let context;
  let demo;
  let walletServer;
  t.after(async () => {
    try {
      await context?.close();
      await demo?.close();
      if (walletServer) await new Promise((resolve) => walletServer.close(resolve));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const packagedExtension = process.env.SOLQKIT_EXTENSION_DIR;
  const extension = packagedExtension ? resolve(packagedExtension) : join(directory, "extension");
  if (!packagedExtension) await buildExtension(extension);
  demo = await serveApps();
  walletServer = await serveDemo({ market: createMarketApi({ apiKey: "test-key", fetchImpl: mockMarketFetch }) });
  context = await chromium.launchPersistentContext(join(directory, "profile"), {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker", { timeout: 8000 });
  const popup = await context.newPage();
  const wallet = await context.newPage();
  const app = await context.newPage();
  const sameSite = await context.newPage();
  const [appOrigin] = demo.origins;
  const popupUrl = new URL("popup.html", worker.url()).href;
  await Promise.all([popup.goto(popupUrl), app.goto(appOrigin), sameSite.goto(appOrigin)]);
  await enableTestPasskey(wallet);
  await wallet.goto(walletOrigin);
  await wallet.getByRole("tab", { name: "Test Wallet" }).click();

  async function walletStep(name, status) {
    await wallet.bringToFront();
    await wallet.getByRole("button", { name, exact: true }).click();
    await wallet.waitForFunction((expected) => {
      const element = document.querySelector("#status");
      return element.textContent === expected || element.dataset.error === "true";
    }, status, { timeout: 25_000 });
    assert.equal(await wallet.locator("#status").textContent(), status);
  }

  await walletStep("Create passkey wallet", "Wallet enrolled and funded with local test tokens.");
  await wallet.getByLabel("Backup passphrase", { exact: true }).fill("local browser backup phrase");
  await wallet.getByLabel("Confirm backup passphrase").fill("local browser backup phrase");
  await walletStep("Enable Falcon", "Hybrid approval is active.");
  await walletStep("Link to Chrome demo", "Chrome demo linked. Keep this tab open to approve withdrawals.");
  const walletAddress = await wallet.locator("#wallet").textContent();

  assert.equal((await sendApp(app, { method: "testTransfer" })).ok, false);
  await app.getByRole("button", { name: "Connect SolQKit" }).click();
  await popup.getByRole("button", { name: `Connect ${appOrigin}` }).click();
  await textIs(app, "#account", walletAddress);
  const { value: fixture } = await sendApp(app, { method: "testTransfer" });
  assert.equal(fixture.wallet, walletAddress);
  assert.equal(fixture.mint, liquidMint);

  // Changed destinations are rejected even if the app already has a connection grant.
  const pending = { method: "withdraw", requestId: crypto.randomUUID(), expiresAt: Date.now() + 60_000,
    transfer: { ...fixture, amount: "1250000" } };
  const changed = await sendApp(app, { ...pending, transfer: { ...pending.transfer, recipient: walletAddress } });
  assert.equal(changed.ok, false);
  assert.match(changed.error, /test token accounts/);
  assert.equal((await sendApp(app, { ...pending, expiresAt: Date.now() - 1 })).ok, false);
  assert.equal((await sendApp(app, pending)).ok, true);
  assert.equal((await sendApp(app, pending)).ok, true);
  const altered = await sendApp(app, { ...pending, transfer: { ...pending.transfer, amount: "1250001" } });
  assert.equal(altered.ok, false);
  assert.match(altered.error, /already in use/);
  const crossTab = await sendApp(sameSite, { method: "withdrawalStatus", requestId: pending.requestId });
  assert.equal(crossTab.ok, false);
  assert.match(crossTab.error, /another page/);
  const reject = popup.getByRole("button", { name: `Decline withdrawal ${appOrigin}` });
  await reject.waitFor();
  assert.equal(await reject.count(), 1);
  await reject.click();

  async function expectDestination(amount) {
    const balance = await rpc.getTokenAccountBalance(new PublicKey(fixture.destination), "confirmed");
    assert.equal(balance.value.amount, amount);
  }

  await expectDestination("0");
  await app.getByRole("button", { name: "Request withdrawal" }).click();
  await reject.click();
  await textIs(app, "#status", "Withdrawal declined");
  await expectDestination("0");

  // Let an already displayed review expire before the user hits Approve.
  const expiring = { ...pending, requestId: crypto.randomUUID(), expiresAt: Date.now() + 4000 };
  assert.equal((await sendApp(app, expiring)).ok, true);
  const review = popup.getByRole("button", { name: `Review withdrawal ${appOrigin}` });
  await review.click();
  const panel = wallet.getByRole("region", { name: "Extension withdrawal review" });
  await panel.waitFor();
  await delay(Math.max(0, expiring.expiresAt - Date.now()) + 25);
  await walletStep("Approve with passkey and Falcon-512", "Withdrawal request expired");
  await expectDestination("0");

  await app.getByRole("button", { name: "Request withdrawal" }).click();
  await review.waitFor();
  const liveWorker = context.serviceWorkers().find((candidate) => candidate.url() === worker.url());
  await restartWorker(popup, liveWorker);
  await review.click();
  await panel.waitFor();
  const details = await panel.locator("dd").allTextContents();
  assert.deepEqual(details, [
    appOrigin, "LocalNet", fixture.wallet, "1.25 test tokens", fixture.mint,
    fixture.source, fixture.recipient, fixture.destination,
  ]);
  await walletStep("Approve with passkey and Falcon-512", `Dual-approved withdrawal for ${appOrigin} confirmed.`);
  const signature = await wallet.locator("#receipt").textContent();
  await textIs(app, "#receipt", signature);
  assert.ok(signature);
  await expectDestination("1250000");
  const transaction = await rpc.getTransaction(signature, { commitment: "confirmed" });
  assert.equal(transaction?.meta?.err, null);
  assert.ok(transaction.meta.postTokenBalances.some(({ mint, owner, uiTokenAmount }) =>
    mint === fixture.mint && owner === fixture.recipient && uiTokenAmount.amount === "1250000"));

  const revoked = { ...pending, requestId: crypto.randomUUID(), expiresAt: Date.now() + 60_000 };
  assert.equal((await sendApp(app, revoked)).ok, true);
  await review.click();
  await panel.waitFor();
  await popup.getByRole("button", { name: `Revoke ${appOrigin}` }).click();
  await app.getByRole("button", { name: "Connect SolQKit" }).click();
  await popup.getByRole("button", { name: `Connect ${appOrigin}` }).click();
  await textIs(app, "#account", walletAddress);
  await walletStep("Approve with passkey and Falcon-512", "The requesting site disconnected or closed");
  await expectDestination("1250000");
});
