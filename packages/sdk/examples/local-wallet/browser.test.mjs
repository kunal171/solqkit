import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { origin } from "./config.mjs";
import { enableTestPasskey, startTestValidator } from "./browser-fixture.mjs";
import { createMarketApi } from "./market-api.mjs";
import { liquidMint, mockMarketFetch, otherMint, thinMint } from "./market-fixture.mjs";
import { serveDemo } from "./serve.mjs";

test("Chromium restores a Falcon backup in a fresh profile and confirms a hybrid withdrawal", { timeout: 120_000 }, async (t) => {
  const rpc = await startTestValidator(t);
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });
  server = await serveDemo({ market: createMarketApi({ apiKey: "test-key", fetchImpl: mockMarketFetch }) });
  browser = await chromium.launch();
  const pageErrors = [];
  async function openWalletPage() {
    const page = await browser.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const authenticator = await enableTestPasskey(page);
    await page.goto(origin);
    await page.getByRole("tab", { name: "Test Wallet" }).click();
    return { page, ...authenticator };
  }

  const original = await openWalletPage();
  let page = original.page;

  async function step(button, status) {
    try {
      await page.getByRole("button", { name: button, exact: true }).click({ timeout: 10_000 });
      await page.waitForFunction(
        (message) => {
          const status = document.querySelector("#status");
          return status.textContent === message || status.dataset.error === "true";
        },
        status,
        { timeout: 25_000 },
      );
      assert.equal(await page.locator("#status").textContent(), status);
    } catch (error) {
      const shown = await page.locator("#status").textContent();
      throw new Error(`${button}: ${shown}\n${pageErrors.join("\n")}`, { cause: error });
    }
  }
  const passphrase = "local browser backup phrase";
  await step("Create passkey wallet", "Wallet enrolled and funded with local test tokens.");
  const originalWallet = await page.locator("#wallet").textContent();
  await page.getByLabel("Backup passphrase", { exact: true }).fill(passphrase);
  await page.getByLabel("Confirm backup passphrase").fill(passphrase);
  await step("Enable Falcon", "Hybrid approval is active.");
  assert.equal(await page.getByLabel("Backup passphrase", { exact: true }).inputValue(), "");
  const exported = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download encrypted backup" }).click();
  const download = await exported;
  const encryptedFile = await readFile(await download.path());
  const stored = await page.evaluate(() => localStorage.getItem("solqkit:localnet:falcon-backup"));
  assert.equal(encryptedFile.toString(), stored);
  assert.ok(!stored.includes(passphrase));
  assert.ok(!stored.includes(originalWallet));
  const { credentials } = await original.client.send("WebAuthn.getCredentials",
    { authenticatorId: original.authenticatorId });
  assert.equal(credentials.length, 1);
  await page.close();

  const restored = await openWalletPage();
  page = restored.page;
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await restored.client.send("WebAuthn.addCredential",
    { authenticatorId: restored.authenticatorId, credential: credentials[0] });
  await page.getByLabel("Encrypted backup file").setInputFiles({
    name: "solqkit-falcon-backup.json", mimeType: "application/json", buffer: encryptedFile,
  });
  await page.getByLabel("Restore passphrase").fill("incorrect test passphrase");
  await step("Restore wallet", "Incorrect passphrase or damaged Falcon backup");
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await page.getByLabel("Restore passphrase").fill(passphrase);
  await step("Restore wallet", "Wallet restored. Use the original passkey to approve withdrawals.");
  assert.equal(await page.locator("#wallet").textContent(), originalWallet);
  assert.equal(await page.locator("#policy").textContent(), "Passkey + Falcon-512");
  await step("Review withdrawal", "Review the mint, recipient and amount before approving.");
  assert.match(await page.locator("#withdrawal-market").textContent(), /USD Coin/);
  assert.match(await page.locator("#withdrawal-market-label").textContent(), /LocalNet test tokens have no USD value/);
  assert.match(await page.locator("#withdrawal-details").textContent(), new RegExp(liquidMint));

  await page.getByLabel("Test token amount").fill("1.25");
  assert.equal(await page.locator("#withdrawal").isVisible(), false);
  assert.equal(await page.locator("#withdraw").isDisabled(), true);
  await step("Review withdrawal", "Review the mint, recipient and amount before approving.");
  assert.match(await page.locator("#withdrawal-details").textContent(), /1\.25 test tokens/);
  const recipient = await page.locator("#withdrawal-details div").filter({ hasText: /^Recipient/ }).locator("dd").textContent();
  await step("Approve test withdrawal", "Dual-approved withdrawal confirmed.");
  assert.equal(await page.locator("#policy").textContent(), "Passkey + Falcon-512");
  assert.equal(await page.locator("#balance").textContent(), "1.25");
  const signature = await page.locator("#receipt").textContent();
  const receipt = await rpc.getTransaction(signature, { commitment: "confirmed" });
  assert.equal(receipt?.meta?.err, null);
  assert.equal(receipt?.meta?.postTokenBalances?.some(
    ({ uiTokenAmount, mint, owner }) => uiTokenAmount.amount === "1250000" && mint === liquidMint && owner === recipient,
  ), true);
});

test("Token Review and Hot Tokens use market data, charts and periodic quotes", { timeout: 45_000 }, async (t) => {
  let now = 1797192000000;
  let price = "1.0004";
  let hotRequests = 0;
  const paths = [];
  const market = createMarketApi({
    apiKey: "test-key",
    now: () => now,
    async fetchImpl(url) {
      paths.push(url);
      const original = await mockMarketFetch(url);
      if (!url.pathname.endsWith("trending_pools")) return original;
      hotRequests += 1;
      const response = await original.json();
      response.data[0].attributes.base_token_price_usd = price;
      return Response.json(response);
    },
  });
  const server = await serveDemo({ market });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.clock.install({ time: new Date(now) });
  await page.goto(origin);
  const mintField = page.getByLabel("Solana mint address");
  const reviewButton = page.getByRole("button", { name: "Review token" });
  await reviewButton.click();
  await page.locator("#token-result").getByText("USD Coin · USDC").waitFor();
  assert.equal(await page.locator("#token-result").getByRole("link", { name: "Powered by CoinGecko API" }).getAttribute("href"),
    "https://www.coingecko.com/api");
  assert.match(await page.locator("#token-result").textContent(), /\$1\.0004/);
  await mintField.fill(thinMint);
  await reviewButton.click();
  await page.getByText(/Thin liquidity/).waitFor();
  await mintField.fill(otherMint);
  await reviewButton.click();
  await page.getByText(/incomplete market data/).waitFor();

  await page.getByRole("tab", { name: "Hot Tokens" }).click();
  await page.locator("#market-chart").waitFor({ state: "visible" });
  assert.equal(await page.locator(".token-row").count(), 2);
  assert.equal(hotRequests, 1);
  assert.ok(await page.locator("#market-chart").evaluate((canvas) =>
    canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some((byte) => byte !== 0)));

  await page.getByRole("button", { name: "7d", exact: true }).click();
  await page.getByRole("img", { name: /^7d USD price history/ }).waitFor();
  assert.ok(paths.some((url) => url.searchParams.get("aggregate") === "4"));
  now += 61_000;
  price = "1.03246";
  await page.clock.fastForward(61_000);
  await page.locator("#market-stats").getByText("$1.03246", { exact: true }).waitFor();
  assert.ok(hotRequests >= 2);

  await page.getByRole("button", { name: /TEST Example Token/ }).click();
  await page.locator("#market-detail").getByRole("heading", { name: "Example Token" }).waitFor();
  await page.getByRole("button", { name: "Review mint" }).click();
  await page.getByText(/Thin liquidity/).waitFor();
  assert.equal(await mintField.inputValue(), thinMint);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});
