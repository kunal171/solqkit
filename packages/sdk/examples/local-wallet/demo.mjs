import { falcon512 } from "@noble/post-quantum/falcon.js";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  createWalletCredential, enableHybridWallet, enrollWallet, passkeyApprover, solqkitProgram, withdrawSplTokens,
} from "../../dist/index.js";
import { programId, rpcUrl, rpId } from "./config.mjs";
import { createTestTokens, withdrawalAmount } from "./test-tokens.mjs";

// Anchor's Borsh layouts expect Buffer when the browser bundler omits it.
globalThis.Buffer ??= Buffer;

const connection = new Connection(rpcUrl, "confirmed");
const program = solqkitProgram(connection, new PublicKey(programId));
const create = document.querySelector("#create");
const enable = document.querySelector("#enable");
const withdraw = document.querySelector("#withdraw");
const status = document.querySelector("#status");
const balance = document.querySelector("#balance");
const policy = document.querySelector("#policy");
const receipt = document.querySelector("#receipt");
let wallet;
let signer;
let enabled = false;
let withdrawn = false;

function refreshButtons(busy) {
  create.disabled = busy || Boolean(wallet);
  enable.disabled = busy || !wallet || enabled;
  withdraw.disabled = busy || !enabled || withdrawn;
}

function handle(button, operation) {
  button.addEventListener("click", async () => {
    refreshButtons(true);
    delete status.dataset.error;
    status.textContent = "Waiting for approval and confirmation…";
    try {
      await operation();
    } catch (error) {
      status.dataset.error = "true";
      status.textContent = error.message;
      console.error(error);
    } finally {
      refreshButtons(false);
    }
  });
}

/** Creates an in-memory signer for the local fixture's test assets. */
function createFalconSigner() {
  const { publicKey, secretKey } = falcon512.keygen();
  return {
    publicKey,
    async sign(message) {
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const signature = falcon512.sign(message, secretKey);
        if (signature[0] !== 0x39) throw new Error("Expected a compressed Falcon-512 signature");
        // The verifier accepts the compressed signature followed by zero padding.
        if (signature.length <= 666) {
          const wire = new Uint8Array(666);
          wire.set(signature);
          return wire;
        }
      }
      throw new Error("Falcon signature did not fit the Solana verifier format");
    },
  };
}

handle(create, async () => {
  const payer = Keypair.generate();
  const funds = await connection.requestAirdrop(payer.publicKey, 1_000_000_000);
  const recent = await connection.getLatestBlockhash("confirmed");
  const funded = await connection.confirmTransaction({ ...recent, signature: funds }, "confirmed");
  if (funded.value.err) throw new Error("The local faucet rejected the airdrop");

  const credential = await createWalletCredential({
    rpId,
    rpName: "SolQKit",
    user: { handle: crypto.getRandomValues(new Uint8Array(32)), name: "local-demo", displayName: "Local demo" },
  });
  const workflow = {
    program,
    payer: payer.publicKey,
    approve: passkeyApprover(credential, rpId),
    submit: (instructions) => sendAndConfirmTransaction(connection, new Transaction().add(...instructions), [payer]),
  };
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const addresses = await enrollWallet(workflow, salt, credential.publicKey);
  const tokens = await createTestTokens(connection, payer, addresses.authority);
  wallet = { workflow, address: addresses.wallet, tokens };
  document.querySelector("#wallet").textContent = wallet.address.toBase58();
  policy.textContent = "Passkey";
  balance.textContent = (await connection.getTokenAccountBalance(tokens.destination)).value.uiAmountString;
  status.textContent = "Wallet enrolled and funded with local test tokens.";
});

handle(enable, async () => {
  signer ??= createFalconSigner();
  await enableHybridWallet(wallet.workflow, wallet.address, signer);
  enabled = true;
  policy.textContent = "Passkey + Falcon-512";
  status.textContent = "Hybrid approval is active.";
});

handle(withdraw, async () => {
  const signature = await withdrawSplTokens(wallet.workflow, {
    ...wallet.tokens, wallet: wallet.address, amount: withdrawalAmount,
  }, signer);
  withdrawn = true;
  balance.textContent = (await connection.getTokenAccountBalance(wallet.tokens.destination)).value.uiAmountString;
  receipt.textContent = signature;
  status.textContent = "Dual-approved withdrawal confirmed.";
});
