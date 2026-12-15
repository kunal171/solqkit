import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { readApproval, verifyEnrollment } from "../approval.mjs";
import { openReceipts } from "../receipts.mjs";
import { enrollmentFixture } from "./passkey-fixture.mjs";

const config = {
  programId: new PublicKey("HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m"),
  origin: "http://localhost:4173",
  rpId: "localhost",
  expiresAt: 190,
};

test("only a verified, origin-bound passkey may authorize its enrollment", async () => {
  const { body, wallet } = await enrollmentFixture(config);
  const verified = await verifyEnrollment(readApproval(body), config, 100);
  assert.ok(verified.wallet.equals(wallet));
  assert.equal(verified.proof.approval.expiresAt, 190n);

  for (const changes of [
    { origin: "https://app.example" }, { rpId: "app.example" }, { action: 9 }, { flags: 1 },
  ]) {
    const bad = await enrollmentFixture(config, changes);
    await assert.rejects(verifyEnrollment(readApproval(bad.body), config, 100), { status: 400 });
  }
  const anotherWallet = await enrollmentFixture(config);
  await assert.rejects(verifyEnrollment(readApproval({ ...body, salt: anotherWallet.body.salt }), config, 100), { status: 400 });
  await assert.rejects(verifyEnrollment(readApproval(body), config, 190), { status: 400 });
  const signature = Buffer.from(body.signature, "base64url");
  signature[signature.length - 1] ^= 1;
  await assert.rejects(
    verifyEnrollment(readApproval({ ...body, signature: signature.toString("base64url") }), config, 100),
    { status: 400 },
  );
  assert.throws(() => readApproval({ ...body, transaction: "untrusted" }), { status: 400 });
});

test("durable receipts deduplicate attempts and bound both app and service spending", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "solqkit-receipts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "receipts.sqlite");
  const alice = { id: "alice", dailyLimit: 1 };
  const bob = { id: "bob", dailyLimit: 2 };
  const first = {
    id: randomUUID(), fingerprint: "first", wallet: "wallet-one", authority: "authority-one",
    signature: "signature-one", lastValidBlockHeight: 200,
  };
  const second = { ...first, id: randomUUID(), fingerprint: "second", wallet: "wallet-two", signature: "signature-two" };

  const db = openReceipts(path, "test-deployment");
  try {
    assert.equal(db.reserve(alice, first, 2, 1000).created, true);
  } finally {
    db.close();
  }
  const reopened = openReceipts(path, "test-deployment");
  try {
    assert.equal(reopened.reserve(alice, first, 2, 1001).created, false);
    assert.throws(() => reopened.reserve(alice, { ...first, fingerprint: "different" }, 2, 1001), { status: 409 });
    assert.equal(reopened.find(bob.id, first.id), undefined);
    assert.throws(() => reopened.reserve(bob, { ...second, wallet: first.wallet }, 2, 1001), { status: 409 });
    assert.throws(() => reopened.reserve(alice, second, 2, 1001), { status: 429 });
    assert.equal(reopened.finish(alice.id, first.id, "failed").state, "failed");
    assert.throws(() => reopened.reserve(alice, second, 2, 1001), { status: 429 });
    assert.equal(reopened.reserve(bob, second, 2, 1001).created, true);
    const third = { ...second, id: randomUUID(), wallet: "wallet-three" };
    assert.throws(() => reopened.reserve(bob, third, 2, 1001), { status: 429 });
    assert.equal(reopened.reserve(bob, third, 2, 1001 + 24 * 60 * 60 * 1000).created, true);
    assert.throws(() => openReceipts(path, "another-deployment"), /another wallet deployment/);
  } finally {
    reopened.close();
  }
});
