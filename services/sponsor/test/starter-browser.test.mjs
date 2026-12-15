import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { SPL_TOKEN_PROGRAM_ID } from "solqkit";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { enableTestPasskey, startTestValidator } from "../../../packages/sdk/examples/local-wallet/browser-fixture.mjs";
import { loadSponsorConfig } from "../config.mjs";
import { createEnrollmentService } from "../enrollment.mjs";
import { sponsorHttpServer } from "../http.mjs";
import { openReceipts } from "../receipts.mjs";
import { createWithdrawalService } from "../withdrawal.mjs";

const { chromium } = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url))("playwright-core");
const starter = new URL("../../../examples/nextjs-wallet/", import.meta.url);
const localHttp = "http://127.0.0.1:4173";
const token = () => randomBytes(32).toString("base64url");
const exec = promisify(execFile);
const ataProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (owner, mint) => PublicKey.findProgramAddressSync(
  [new PublicKey(owner).toBytes(), SPL_TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()], ataProgram,
)[0];

async function testTokens(rpc, payer, keyPath, scratch, authority, recipient) {
  const mint = Keypair.generate();
  const mintPath = join(scratch, "mint.json");
  await writeFile(mintPath, JSON.stringify(Array.from(mint.secretKey)), { mode: 0o600 });
  const args = ["--url", rpc.rpcEndpoint, "--program-id", SPL_TOKEN_PROGRAM_ID.toBase58(), "--fee-payer", keyPath];
  const cli = (...instruction) => exec("spl-token", [...instruction, ...args], { timeout: 45000 });
  await cli("create-token", "--decimals", "6", "--mint-authority", payer.toBase58(), mintPath);
  await cli("create-account", mint.publicKey.toBase58(), "--owner", authority);
  await cli("create-account", mint.publicKey.toBase58(), "--owner", recipient.toBase58());
  const source = ata(authority, mint.publicKey);
  const destination = ata(recipient, mint.publicKey);
  await cli("mint", "--mint-authority", keyPath, mint.publicKey.toBase58(), "2", source.toBase58());
  return { mint: mint.publicKey, source, destination };
}

test("mobile Chromium recovers sponsored enrollment and withdrawal receipts after lost responses", { timeout: 180_000 }, async (t) => {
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
    id: "browser-pilot", tokenSha256: createHash("sha256").update(appToken).digest("hex"), dailyLimit: 2,
  }]));
  const config = await loadSponsorConfig({
    SOLQKIT_SPONSOR_CLUSTER: cluster,
    SOLQKIT_SPONSOR_ORIGIN: origin,
    SOLQKIT_SPONSOR_PROGRAM_ID: programId,
    SOLQKIT_SPONSOR_KEYPAIR: keyPath,
    SOLQKIT_SPONSOR_APPS: apps,
    SOLQKIT_SPONSOR_DB: join(scratch, "receipts.sqlite"),
    SOLQKIT_SPONSOR_DAILY_LIMIT: "2",
  });
  const receipts = openReceipts(config.dbPath, config.scope);
  const send = config.connection.sendRawTransaction.bind(config.connection);
  let broadcasts = 0;
  config.connection.sendRawTransaction = async (...args) => {
    broadcasts += 1;
    return send(...args);
  };
  const sponsor = sponsorHttpServer(
    createEnrollmentService(config, receipts), config.apps, createWithdrawalService(config, receipts),
  );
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
  let withdrawal;
  let withdrawalRequest;
  let tamperedStatus;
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
    if (request.method() === "PUT" && url.pathname.includes("/enrollments/") && !original) {
      const response = await route.fetch(forwarded);
      if (response.status() !== 202) return route.fulfill({ response });
      original = await response.json();
      return route.abort("connectionreset");
    }
    if (request.method() === "PUT" && url.pathname.includes("/withdrawals/") && !withdrawal) {
      const payload = request.postDataJSON();
      const tampered = await route.fetch({ ...forwarded, postData: JSON.stringify({ ...payload, amount: "1" }) });
      tamperedStatus = tampered.status();
      const response = await route.fetch(forwarded);
      if (response.status() !== 202) return route.fulfill({ response });
      withdrawal = await response.json();
      withdrawalRequest = { path: url.pathname, payload };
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
    const recipient = Keypair.generate().publicKey;
    const tokens = await testTokens(rpc, config.payer.publicKey, keyPath, scratch, original.authority, recipient);
    const panel = page.getByRole("region", { name: "Sponsored withdrawal" });
    await panel.getByLabel("Token mint").fill(tokens.mint.toBase58());
    await panel.getByLabel("Recipient wallet").fill(recipient.toBase58());
    await panel.getByLabel("Amount in tokens").fill("1.25");
    await panel.getByRole("button", { name: "Review sponsored withdrawal" }).click();
    await panel.getByText("1.25 tokens", { exact: true }).waitFor();
    assert.equal(await panel.getByText(tokens.destination.toBase58(), { exact: true }).count(), 1);
    await panel.getByRole("button", { name: "Approve sponsored withdrawal" }).click();
    const checkWithdrawal = panel.getByRole("button", { name: "Check withdrawal receipt" });
    await checkWithdrawal.waitFor({ timeout: 35000 });
    await page.waitForFunction(() => !document.querySelector('[aria-label="Sponsored withdrawal"] button')?.disabled);
    assert.equal(tamperedStatus, 400);
    assert.ok(withdrawal?.signature, "The sponsor accepted only the unmodified withdrawal.");
    await page.reload();
    const withdrawalFinalized = panel.getByText("Withdrawal finalized.", { exact: true });
    for (let attempt = 0; attempt < 45 && !await withdrawalFinalized.isVisible(); attempt += 1) {
      if (await checkWithdrawal.isVisible()) await checkWithdrawal.click({ timeout: 10000 });
      await delay(1000);
    }
    assert.equal(await withdrawalFinalized.isVisible(), true);
    assert.equal(await panel.getByTestId("withdrawal-signature").textContent(), withdrawal.signature);
    const retry = await fetch(localHttp + withdrawalRequest.path, {
      method: "PUT", headers: { authorization, "content-type": "application/json", origin },
      body: JSON.stringify(withdrawalRequest.payload),
    });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).signature, withdrawal.signature);
    assert.equal(broadcasts, 2);
    assert.equal((await rpc.getTokenAccountBalance(tokens.source, "finalized")).value.amount, "750000");
    assert.equal((await rpc.getTokenAccountBalance(tokens.destination, "finalized")).value.amount, "1250000");
    assert.equal(await rpc.getBalance(recipient, "finalized"), 0);
    const paid = await rpc.getTransaction(withdrawal.signature, { commitment: "finalized" });
    assert.equal(paid?.meta?.err, null);
    assert.equal(paid.meta.preBalances[0] - paid.meta.postBalances[0], paid.meta.fee);
    console.log(JSON.stringify({ cluster, enrollment: original.signature, withdrawal: withdrawal.signature, slot: paid.slot,
      wallet: original.wallet, mint: tokens.mint.toBase58(), destination: tokens.destination.toBase58(), fee: paid.meta.fee }));

  } catch (error) {
    console.error("Browser diagnostics", await page.getByRole("status").allTextContents(), diagnostics, logs);
    throw error;
  }
});
