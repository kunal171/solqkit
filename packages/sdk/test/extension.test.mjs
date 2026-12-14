import assert from "node:assert/strict";
import { test } from "node:test";
import { registerExtensionWallet } from "../dist/extension.js";

test("wallet discovery advertises connection features and silent connection avoids prompting", async (t) => {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  let registered;
  window.addEventListener("wallet-standard:register-wallet", (event) => {
    event.detail({ register: (wallet) => { registered = wallet; } });
  }, { once: true });
  let approved = false;
  let requests = 0;
  const account = { address: "fixture", publicKey: new Uint8Array(32), chains: ["solana:localnet"], features: [] };
  const wallet = registerExtensionWallet({
    name: "Test wallet",
    icon: "data:image/png;base64,",
    chains: ["solana:localnet"],
  }, {
    async accounts() { return approved ? [account] : []; },
    async connect() { requests += 1; approved = true; },
    async disconnect() { approved = false; },
    onAccountsChanged() {},
  });

  const changes = [];
  const { connect } = wallet.features["standard:connect"];
  const { disconnect } = wallet.features["standard:disconnect"];
  const unsubscribe = wallet.features["standard:events"].on("change", ({ accounts }) => changes.push(accounts));
  assert.equal(registered, wallet);
  assert.deepEqual(Object.keys(wallet.features), ["standard:connect", "standard:disconnect", "standard:events"]);
  assert.deepEqual(await connect({ silent: true }), { accounts: [] });
  assert.equal(requests, 0);
  assert.deepEqual(await connect(), { accounts: [account] });
  await disconnect();
  unsubscribe();
  assert.deepEqual(wallet.accounts, []);
  assert.deepEqual(changes, [[account], []]);
});
