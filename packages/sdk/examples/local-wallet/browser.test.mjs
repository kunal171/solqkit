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
import { serveDemo } from "./serve.mjs";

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

test("Chromium enrolls a passkey, enables Falcon and withdraws local tokens", { timeout: 120_000 }, async (t) => {
  await access(artifact);
  const ledger = await mkdtemp(join(tmpdir(), "solqkit-validator-"));
  const validator = spawn("solana-test-validator", [
    "--ledger", ledger, "--bind-address", "127.0.0.1", "--rpc-port", String(rpcPort),
    "--faucet-port", "17901", "--bpf-program", programId, artifact,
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
      await rm(ledger, { recursive: true, force: true });
    }
  });

  let rpc;
  try {
    rpc = await waitForProgram(validator);
  } catch (error) {
    throw new Error(`Validator startup failed: ${spawnError ?? error}\n${output}`);
  }
  server = await serveDemo();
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

  for (const [button, status] of [
    ["Create passkey wallet", "Wallet enrolled and funded with local test tokens."],
    ["Enable Falcon", "Hybrid approval is active."],
    ["Withdraw 2 test tokens", "Dual-approved withdrawal confirmed."],
  ]) {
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
  assert.equal(await page.locator("#policy").textContent(), "Passkey + Falcon-512");
  assert.equal(await page.locator("#balance").textContent(), "2");
  const signature = await page.locator("#receipt").textContent();
  const receipt = await rpc.getTransaction(signature, { commitment: "confirmed" });
  assert.equal(receipt?.meta?.err, null);
  assert.equal(receipt?.meta?.postTokenBalances?.some(
    ({ uiTokenAmount }) => uiTokenAmount.amount === "2000000",
  ), true);
});
