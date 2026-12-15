import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { startTestValidator } from "../../../packages/sdk/examples/local-wallet/browser-fixture.mjs";
import { localDeployment } from "../../../packages/sdk/examples/local-wallet/config.mjs";
import { loadSponsorConfig } from "../config.mjs";
import { createEnrollmentService } from "../enrollment.mjs";
import { sponsorHttpServer } from "../http.mjs";
import { openReceipts } from "../receipts.mjs";
import { enrollmentFixture } from "./passkey-fixture.mjs";

test("a LocalNet sponsorship survives a lost broadcast response and a service restart", { timeout: 120_000 }, async (t) => {
  const rpc = await startTestValidator(t);
  const sandbox = await mkdtemp(join(tmpdir(), "solqkit-sponsor-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const payer = Keypair.generate();
  const airdrop = await rpc.requestAirdrop(payer.publicKey, 50_000_000);
  const recent = await rpc.getLatestBlockhash("confirmed");
  assert.equal((await rpc.confirmTransaction({ ...recent, signature: airdrop }, "confirmed")).value.err, null);
  const initialBalance = await rpc.getBalance(payer.publicKey);
  const firstKey = randomBytes(32).toString("base64url");
  const secondKey = randomBytes(32).toString("base64url");
  const tokenSha256 = (key) => createHash("sha256").update(key).digest("hex");
  const keyPath = join(sandbox, "payer.json");
  const appsPath = join(sandbox, "apps.json");
  await writeFile(keyPath, JSON.stringify(Array.from(payer.secretKey)), { mode: 0o600 });
  await writeFile(appsPath, JSON.stringify([
    { id: "first", tokenSha256: tokenSha256(firstKey), dailyLimit: 1 },
    { id: "second", tokenSha256: tokenSha256(secondKey), dailyLimit: 2 },
  ]));
  const config = await loadSponsorConfig({
    SOLQKIT_SPONSOR_PROGRAM_ID: localDeployment.programId,
    SOLQKIT_SPONSOR_KEYPAIR: keyPath,
    SOLQKIT_SPONSOR_APPS: appsPath,
    SOLQKIT_SPONSOR_DB: join(sandbox, "receipts.sqlite"),
    SOLQKIT_SPONSOR_DAILY_LIMIT: "2",
  });
  const send = config.connection.sendRawTransaction.bind(config.connection);
  let broadcasts = 0;
  config.connection.sendRawTransaction = async (...args) => {
    broadcasts += 1;
    await send(...args);
    throw new Error("Simulate losing the response after submission.");
  };

  async function openHttp() {
    const receipts = openReceipts(config.dbPath, config.scope);
    const server = sponsorHttpServer(createEnrollmentService(config, receipts), config.apps);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
      async request(path, key, body) {
        const headers = key ? { Authorization: "Bearer " + key } : {};
        if (body) headers["Content-Type"] = "application/json";
        const response = await fetch(base + path, {
          method: body ? "PUT" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
        });
        return { status: response.status, body: await response.json() };
      },
      async close() {
        await new Promise((resolve) => server.close(resolve));
        receipts.close();
      },
    };
  }

  let service = await openHttp();
  try {
    assert.equal((await service.request("/v1/deployment")).status, 401);
    const { body: deployment } = await service.request("/v1/deployment", firstKey);
    assert.equal(deployment.cluster, "localnet");
    assert.equal(deployment.programId, config.programId.toBase58());
    const fixture = await enrollmentFixture({ ...deployment, programId: config.programId });
    const path = "/v1/enrollments/" + randomUUID();
    const [initial, retry] = await Promise.all([
      service.request(path, firstKey, fixture.body),
      service.request(path, firstKey, fixture.body),
    ]);
    assert.equal(initial.status, 202);
    assert.equal(retry.status, 202);
    assert.equal(initial.body.signature, retry.body.signature);
    assert.equal(initial.body.wallet, fixture.wallet.toBase58());
    assert.equal(initial.body.authority, fixture.authority.toBase58());
    assert.equal(broadcasts, 1);
    assert.equal((await service.request(path, secondKey)).status, 404);
    assert.equal((await service.request(path, firstKey, { ...fixture.body, expiresAt: deployment.expiresAt + 1 })).status, 409);

    await service.close();
    service = await openHttp();
    let receipt;
    for (let attempt = 0; attempt < 45; attempt += 1) {
      const response = await service.request(path, firstKey);
      assert.equal(response.status, 200);
      receipt = response.body;
      if (receipt.state !== "pending") break;
      await delay(1000);
    }
    assert.equal(receipt.state, "finalized");
    assert.equal(receipt.signature, initial.body.signature);
    assert.equal(broadcasts, 1);
    const wallet = await rpc.getAccountInfo(fixture.wallet, "finalized");
    assert.ok(wallet.owner.equals(config.programId));
    const transaction = await rpc.getTransaction(receipt.signature, { commitment: "finalized" });
    assert.equal(transaction.meta.err, null);
    assert.equal(initialBalance - await rpc.getBalance(payer.publicKey, "finalized"), wallet.lamports + transaction.meta.fee);
    const again = await enrollmentFixture({ ...deployment, programId: config.programId });
    assert.equal((await service.request("/v1/enrollments/" + randomUUID(), firstKey, again.body)).status, 429);
    assert.equal(broadcasts, 1);
  } finally {
    await service.close();
  }
});
