import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { enableTestPasskey, startTestValidator } from "../../../packages/sdk/examples/local-wallet/browser-fixture.mjs";
import { loadSponsorConfig } from "../config.mjs";
import { createEnrollmentService } from "../enrollment.mjs";
import { sponsorHttpServer } from "../http.mjs";
import { openReceipts } from "../receipts.mjs";

const { chromium } = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url))("playwright-core");
const starter = new URL("../../../examples/nextjs-wallet/", import.meta.url);
const localHttp = "http://127.0.0.1:4173";
const token = () => randomBytes(32).toString("base64url");

test("mobile Chromium restores a sponsored enrollment receipt after a lost response", { timeout: 120_000 }, async (t) => {
  const payerOverride = process.env.SOLQKIT_STARTER_TEST_DEVNET_PAYER;
  const devnet = Boolean(payerOverride);
  const origin = devnet ? "https://solqkit-devnet.vercel.app" : "http://localhost:4173";
  const programId = devnet ? "2MEBNFFYZWwekHNNuJaH9zF9QMHR8hCiuYWgEw6G4Fo7" : "HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m";
  const cluster = devnet ? "devnet" : "localnet";
  const rpc = devnet ? new Connection("https://api.devnet.solana.com", "confirmed") : await startTestValidator(t);
  const scratch = await mkdtemp(join(tmpdir(), "solqkit-starter-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const keyPath = payerOverride || join(scratch, "payer.json");
  if (!devnet) {
    const payer = Keypair.generate();
    const signature = await rpc.requestAirdrop(payer.publicKey, 50_000_000);
    const recent = await rpc.getLatestBlockhash("confirmed");
    assert.equal((await rpc.confirmTransaction({ ...recent, signature }, "confirmed")).value.err, null);
    await writeFile(keyPath, JSON.stringify(Array.from(payer.secretKey)), { mode: 0o600 });
  }

  const appToken = token();
  const password = token();
  const authorization = "Basic " + Buffer.from(`pilot:${password}`).toString("base64");
  const apps = join(scratch, "apps.json");
  await writeFile(apps, JSON.stringify([{
    id: "browser-pilot", tokenSha256: createHash("sha256").update(appToken).digest("hex"), dailyLimit: 1,
  }]));
  const config = await loadSponsorConfig({
    SOLQKIT_SPONSOR_CLUSTER: cluster,
    SOLQKIT_SPONSOR_ORIGIN: origin,
    SOLQKIT_SPONSOR_PROGRAM_ID: programId,
    SOLQKIT_SPONSOR_KEYPAIR: keyPath,
    SOLQKIT_SPONSOR_APPS: apps,
    SOLQKIT_SPONSOR_DB: join(scratch, "receipts.sqlite"),
    SOLQKIT_SPONSOR_DAILY_LIMIT: "1",
  });
  const receipts = openReceipts(config.dbPath, config.scope);
  const send = config.connection.sendRawTransaction.bind(config.connection);
  let broadcasts = 0;
  config.connection.sendRawTransaction = async (...args) => {
    broadcasts += 1;
    return send(...args);
  };
  const sponsor = sponsorHttpServer(createEnrollmentService(config, receipts), config.apps);
  await new Promise((resolve, reject) => {
    sponsor.once("error", reject);
    sponsor.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise((resolve) => sponsor.close(resolve));
    receipts.close();
  });

  const next = spawn(process.execPath, ["server/sponsored.mjs"], {
    cwd: starter, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, SOLQKIT_SPONSORED_DEMO: "true", SOLQKIT_BASE_PATH: "",
      SOLQKIT_CLUSTER: cluster, SOLQKIT_ORIGIN: origin, SOLQKIT_PROGRAM_ID: programId,
      SOLQKIT_PILOT_PORT: "4173", SOLQKIT_PILOT_PASSWORD: password, SOLQKIT_SPONSOR_APP_TOKEN: appToken,
      SOLQKIT_SPONSOR_URL: `http://127.0.0.1:${sponsor.address().port}`,
    },
  });
  let logs = "";
  for (const stream of [next.stdout, next.stderr]) stream.on("data", (chunk) => { logs = (logs + chunk).slice(-2500); });
  t.after(async () => {
    if (next.exitCode !== null || next.signalCode !== null) return;
    const exited = once(next, "exit");
    next.kill("SIGTERM");
    const kill = setTimeout(() => next.kill("SIGKILL"), 5000);
    try { await exited; } finally { clearTimeout(kill); }
  });
  for (let attempt = 0; attempt < 40 && !logs.includes("sponsored starter listening"); attempt += 1) {
    if (next.exitCode !== null) throw new Error(logs);
    await delay(250);
  }
  assert.match(logs, /sponsored starter listening/);
  const noLogin = await fetch(localHttp + "/api/sponsor/deployment");
  assert.equal(noLogin.status, 401);
  const wrongOrigin = await fetch(localHttp + "/api/sponsor/enrollments/" + randomUUID(), {
    method: "PUT", headers: { authorization, "content-type": "application/json", origin: "https://wrong.example" }, body: "{}",
  });
  assert.equal(wrongOrigin.status, 403);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    httpCredentials: { username: "pilot", password },
  });
  await enableTestPasskey(page);
  let original;
  const diagnostics = [];
  page.on("pageerror", (error) => diagnostics.push(error.message));
  // Devnet keeps its real WebAuthn origin in Chromium while this test routes the
  // pilot's page and API to the local server. Only the test browser uses this mapping.
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const forwarded = {
      url: localHttp + url.pathname + url.search,
      headers: { ...await request.allHeaders(), authorization },
    };
    if (request.method() === "PUT" && !original) {
      const response = await route.fetch(forwarded);
      if (response.status() !== 202) return route.fulfill({ response });
      original = await response.json();
      return route.abort("connectionreset");
    }
    return route.fulfill({ response: await route.fetch(forwarded) });
  });

  try {
    const response = await page.goto(origin, { timeout: 30000 });
    assert.equal(response.status(), 200);
    assert.match(response.headers()["cache-control"], /private|no-store/);
    assert.ok(!(await response.text()).includes(appToken));
    assert.equal(await page.evaluate(() => isSecureContext), true);
    await page.getByRole("button", { name: "Create sponsored wallet" }).click();
    const check = page.getByRole("button", { name: "Check enrollment" });
    await check.waitFor({ timeout: 35000 });
    await page.waitForFunction(() => !document.querySelector("section button")?.disabled);
    assert.ok(original?.signature, "The sponsor accepted the original browser assertion.");
    await page.reload();
    const finalized = page.getByRole("heading", { name: "Your wallet is ready" });
    for (let attempt = 0; attempt < 45 && !await finalized.isVisible(); attempt += 1) {
      if (await check.isVisible()) await check.click({ timeout: 10000 });
      await delay(1000);
    }
    assert.equal(await finalized.isVisible(), true);
    assert.equal(await page.getByTestId("enrollment-signature").textContent(), original.signature);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(broadcasts, 1);
    const onChain = await rpc.getTransaction(original.signature, { commitment: "finalized" });
    assert.equal(onChain?.meta?.err, null);
    const wallet = await rpc.getAccountInfo(new PublicKey(original.wallet), "finalized");
    assert.ok(wallet?.owner.equals(config.programId));
    assert.equal(onChain.meta.preBalances[0] - onChain.meta.postBalances[0], wallet.lamports + onChain.meta.fee);
    console.log(JSON.stringify({ cluster, signature: original.signature, slot: onChain.slot, wallet: original.wallet }));
  } catch (error) {
    console.error("Browser diagnostics", await page.getByRole("status").allTextContents(), diagnostics, logs);
    throw error;
  }
});
