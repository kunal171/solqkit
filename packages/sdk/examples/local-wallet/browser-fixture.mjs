import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Connection, PublicKey } from "@solana/web3.js";
import { programId, rpcPort, rpcUrl } from "./config.mjs";
import { liquidMint } from "./market-fixture.mjs";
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

/** Starts and disposes a validator loaded with the test wallet program and mint. */
export async function startTestValidator(t) {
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
  validator.on("error", (error) => { spawnError = error; });
  for (const stream of [validator.stdout, validator.stderr]) {
    stream.on("data", (chunk) => { output = (output + chunk.toString()).slice(-3000); });
  }
  t.after(async () => {
    try {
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
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  let rpc;
  try {
    rpc = await waitForProgram(validator);
  } catch (error) {
    throw new Error(`Validator startup failed: ${spawnError ?? error}\n${output}`);
  }
  return rpc;
}

/** Installs a virtual user-verifying passkey for one Chromium page. */
export async function enableTestPasskey(page) {
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { client, authenticatorId };
}
