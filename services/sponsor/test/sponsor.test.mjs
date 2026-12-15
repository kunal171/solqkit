import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

test("enrollment databases retain receipts and prevent reuse of a finalized withdrawal nonce", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "solqkit-receipt-migration-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "receipts.sqlite");
  // This is the enrollment-only schema before withdrawal sponsorship.
  const previous = new DatabaseSync(path);
  previous.exec(`
    CREATE TABLE enrollments (
      app TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      wallet TEXT NOT NULL, authority TEXT NOT NULL, signature TEXT NOT NULL,
      lastValidBlockHeight INTEGER NOT NULL, state TEXT NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY (app, id)
    ) STRICT;
    INSERT INTO enrollments VALUES ('alice', 'old-id', 'old-hash', 'wallet', 'authority', 'old-signature', 10, 'finalized', 1000);
  `);
  previous.close();
  const receipts = openReceipts(path, "test-deployment");
  t.after(() => receipts.close());
  assert.equal(receipts.find("alice", "old-id").kind, "enrollment");
  assert.equal(receipts.find("alice", "old-id").signature, "old-signature");
  const alice = { id: "alice", dailyLimit: 3 };
  const bob = { id: "bob", dailyLimit: 3 };
  const withdrawal = {
    id: "withdraw-id", fingerprint: "withdraw-hash", wallet: "wallet", authority: "authority", signature: "withdraw-signature",
    kind: "withdrawal", nonce: "1", intent: '{"amount":"1.25"}', lastValidBlockHeight: 11,
  };
  assert.equal(receipts.reserve(alice, withdrawal, 4, 1001).created, true);
  assert.equal(receipts.reserve(alice, withdrawal, 4, 1001).created, false);
  receipts.finish(alice.id, withdrawal.id, "finalized");
  assert.throws(() => receipts.reserve(bob, withdrawal, 4, 1001), { status: 409 });
  assert.equal(receipts.reserve(bob, { ...withdrawal, nonce: "2" }, 4, 1001).created, true);
});
