import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Connection, PublicKey } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { origin, programId, rpcPort, rpcUrl } from "./config.mjs";
import { createMarketApi } from "./market-api.mjs";
import { liquidMint, mockMarketFetch, otherMint, thinMint } from "./market-fixture.mjs";
import { serveDemo } from "./serve.mjs";
import { writeTestMint } from "./write-test-mint.mjs";

const artifact = process.env.SOLQKIT_SBF ?? fileURLToPath(
  new URL("../../../../target/deploy/solqkit_wallet.so", import.meta.url),
);

/** Waits for the local program and a live validator to accept RPC requests. */
async function waitForProgram(validator) {
  const rpc = new Connection(rpcUrl, "confirmed");
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (validator.exitCode !== null || validator.signalCode !== null) throw new Error("Local validator stopped");
    const loaded = await rpc.getAccountInfo(new PublicKey(programId)).catch(() => null);
    if (loaded?.executable) return rpc;
    await delay(250);
  }
  throw new Error("The local validator did not load the SolQKit program");
}

test("Chromium reviews the exact mint and amount before a hybrid test withdrawal", { timeout: 120_000 }, async (t) => {
  await access(artifact);
  const sandbox = await mkdtemp(join(tmpdir(), "solqkit-validator-"));
  const mintFixture = join(sandbox, "mint.json");
  await writeTestMint(mintFixture);
  const validator = spawn("solana-test-validator", [
    "--ledger", join(sandbox, "ledger"), "--bind-address", "127.0.0.1", "--rpc-port", String(rpcPort),
    "--faucet-port", "17901", "--bpf-program", programId, artifact,
    "--account", liquidMint, mintFixture,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let spawnError;
  let server;
  let browser;
  validator.on("error", (error) => { spawnError = error; });
  for (const stream of [validator.stdout, validator.stderr]) {
    stream.on("data", (chunk) => { output = (output + chunk.toString()).slice(-3000); });
  }
  t.after(async () => {
    try {
      await browser?.close();
      if (server) await new Promise((resolve) => server.close(resolve));
    } finally {
      if (validator.exitCode === null && validator.signalCode === null && !spawnError) {
        const exited = once(validator, "exit");
        validator.kill("SIGTERM");
        const kill = setTimeout(() => validator.kill("SIGKILL"), 5000);
        try {
          await exited;
        } finally {
          clearTimeout(kill);
        }
      }
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  let rpc;
  try {
    rpc = await waitForProgram(validator);
  } catch (error) {
    throw new Error(`Validator startup failed: ${spawnError ?? error}\n${output}`);
  }
  server = await serveDemo({ market: createMarketApi({ apiKey: "test-key", fetchImpl: mockMarketFetch }) });
  browser = await chromium.launch();
  const page = await browser.newPage();
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text()); });
  await page.goto(origin);
  await page.getByRole("tab", { name: "Test Wallet" }).click();

  async function step(button, status) {
    try {
      await page.getByRole("button", { name: button }).click({ timeout: 10_000 });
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
  await step("Create passkey wallet", "Wallet enrolled and funded with local test tokens.");
  await step("Enable Falcon", "Hybrid approval is active.");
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
