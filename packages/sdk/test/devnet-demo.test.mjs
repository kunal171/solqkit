import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { checkDevnet, demoDeployment } from "../examples/local-wallet/devnet.mjs";
import { devnetSubmission } from "../examples/local-wallet/devnet-submit.mjs";
import { localDeployment } from "../examples/local-wallet/config.mjs";

const genesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

test("Devnet preflight requires a separate program, HTTPS origin and executable deployment", async () => {
  const address = Keypair.generate().publicKey;
  const env = {
    SOLQKIT_DEMO_CLUSTER: "devnet",
    SOLQKIT_PROGRAM_ID: address.toBase58(),
    SOLQKIT_ORIGIN: "https://wallet.example.org",
    SOLQKIT_RP_ID: "wallet.example.org",
  };
  assert.equal(demoDeployment({}), localDeployment);
  assert.throws(() => demoDeployment({ ...env, SOLQKIT_DEMO_CLUSTER: "mainnet-beta" }), /LocalNet and Devnet/);
  assert.throws(() => demoDeployment({ ...env, SOLQKIT_PROGRAM_ID: localDeployment.programId }), /separate program ID/);
  assert.throws(() => demoDeployment({ ...env, SOLQKIT_ORIGIN: "http://localhost:4173" }), /HTTPS origin/);
  assert.throws(() => demoDeployment({ ...env, SOLQKIT_RP_ID: "unrelated.example" }), /WebAuthn RP ID/);
  const deployment = demoDeployment(env);
  const connection = {
    async getGenesisHash() { return genesis; },
    async getAccountInfo(key) {
      assert.ok(key.equals(address));
      return { executable: true };
    },
  };
  await checkDevnet(deployment, connection);
  await assert.rejects(checkDevnet(deployment, { ...connection, getGenesisHash: async () => "wrong" }), /not Solana Devnet/);
  await assert.rejects(checkDevnet(deployment, { ...connection, getAccountInfo: async () => null }), /before opening the demo/);
});

test("Devnet confirmation loss preserves the signed transaction receipt without rebroadcasting", async () => {
  const payer = Keypair.generate();
  const recipient = Keypair.generate().publicKey;
  const recent = { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 };
  const slot = "fixture:devnet-receipt";
  const entries = new Map();
  const storage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
  const newTransaction = () => new Transaction().add(SystemProgram.transfer({
    fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 1,
  }));
  let broadcasts = 0;
  let signature;
  let status;
  let height = 99;
  const connection = {
    async getLatestBlockhash() { return recent; },
    async sendRawTransaction(bytes) {
      broadcasts += 1;
      const tx = Transaction.from(bytes);
      assert.ok(tx.verifySignatures());
      signature = JSON.parse(storage.getItem(slot)).signature;
      return signature;
    },
    async confirmTransaction(details) {
      assert.deepEqual(details, { ...recent, signature });
      throw new Error("RPC unavailable");
    },
    async getSignatureStatuses(signatures, options) {
      assert.deepEqual(signatures, [signature]);
      assert.equal(options.searchTransactionHistory, true);
      return { value: [status ?? null] };
    },
    async getBlockHeight() { return height; },
  };
  const sender = devnetSubmission(connection, storage, slot, (work) => work());
  await assert.rejects(sender.submit(newTransaction(), [payer]), /Confirmation unavailable/);
  assert.deepEqual(await sender.reconcile(), { signature, state: "pending" });
  await assert.rejects(sender.submit(newTransaction(), [payer]), /Check the previous transaction/);
  assert.equal(broadcasts, 1);

  // A new controller reading the same storage can check the original signature.
  const reopened = devnetSubmission(connection, storage, slot, (work) => work());
  status = { confirmationStatus: "confirmed", err: null };
  assert.deepEqual(await reopened.reconcile(), { signature, state: "confirmed" });
  assert.equal(storage.getItem(slot), null);

  status = null;
  await assert.rejects(reopened.submit(newTransaction(), [payer]), /Confirmation unavailable/);
  height = 101;
  assert.deepEqual(await reopened.reconcile(), { signature, state: "expired" });
  assert.equal(storage.getItem(slot), null);
  assert.equal(broadcasts, 2);
});
