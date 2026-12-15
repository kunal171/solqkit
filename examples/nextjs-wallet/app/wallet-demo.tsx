"use client";

import { useRef, useState } from "react";
import type { DemoDeployment } from "../lib/deployment";
import { createTestWallet, type TestWallet } from "../lib/test-wallet";

type WalletDetails = Awaited<ReturnType<TestWallet["enroll"]>>;

export function WalletDemo({ deployment }: { deployment: DemoDeployment }) {
  const demo = useRef<TestWallet>(null);
  const flight = useRef(false);
  const [feePayer, setFeePayer] = useState("");
  const [wallet, setWallet] = useState<WalletDetails>();
  const [review, setReview] = useState(false);
  const [receipt, setReceipt] = useState("");
  const [balance, setBalance] = useState("");
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  function start() {
    if (demo.current) return;
    if (location.origin !== deployment.origin) {
      setStatus(`Open this demo at ${deployment.origin}.`);
      return;
    }
    demo.current = createTestWallet(deployment);
    setFeePayer(demo.current.feePayer);
  }

  async function run(work: (client: TestWallet) => Promise<void>) {
    if (!demo.current || flight.current) return;
    flight.current = true;
    setBusy(true);
    setStatus("Waiting for Solana…");
    try {
      await work(demo.current);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The wallet action failed.");
    } finally {
      setPending(demo.current.pending()?.signature ?? "");
      setBusy(false);
      flight.current = false;
    }
  }

  async function finishWithdrawal(client: TestWallet, signature: string) {
    // Keep the confirmed receipt even if the separate balance query fails.
    setReceipt(signature);
    setReview(false);
    setStatus("Withdrawal confirmed.");
    setBalance(await client.balance().catch(() => "Unavailable"));
  }

  return (
    <section className="panel" aria-label="Test wallet">
      {!feePayer && <button onClick={start}>Start demo</button>}
      {feePayer && !wallet && (
        <>
          <h2>Fund the test fee payer</h2>
          <p>Send 0.05 {deployment.cluster === "devnet" ? "Devnet SOL" : "LocalNet SOL"} to this address.
            Keep this tab open. The fee-payer key lives in the tab.</p>
          <code data-testid="fee-payer">{feePayer}</code>
          <button disabled={busy || Boolean(pending)} onClick={() => void run(async (client) => {
            setWallet(await client.enroll());
            setBalance(await client.balance().catch(() => "Unavailable"));
            setStatus("Wallet ready. The wallet holds 10 test tokens.");
          })}>Create passkey wallet</button>
        </>
      )}
      {wallet && (
        <>
          <dl>
            <div><dt>Wallet address</dt><dd>{wallet.wallet}</dd></div>
            <div><dt>Recipient balance</dt><dd data-testid="recipient-balance">{balance}</dd></div>
          </dl>
          {!review && !receipt && <button disabled={busy || Boolean(pending)} onClick={() => {
            setStatus("");
            setReview(true);
          }}>Review withdrawal</button>}
          {review && (
            <div className="review">
              <h2>Withdraw 1.25 test tokens</h2>
              <dl>
                <div><dt>Mint</dt><dd>{wallet.mint}</dd></div>
                <div><dt>Source account</dt><dd>{wallet.source}</dd></div>
                <div><dt>Recipient</dt><dd>{wallet.recipient}</dd></div>
                <div><dt>Destination account</dt><dd>{wallet.destination}</dd></div>
              </dl>
              <button disabled={busy || Boolean(pending)} onClick={() => void run(async (client) => {
                await finishWithdrawal(client, await client.withdraw());
              })}>Approve with passkey</button>
            </div>
          )}
        </>
      )}
      {pending && (
        <button disabled={busy} onClick={() => void run(async (client) => {
          const result = await client.check();
          if (result?.state === "confirmed" && result.operation === "withdrawal") {
            await finishWithdrawal(client, result.signature);
          } else if (result) {
            setStatus(`Previous transaction: ${result.state}.`);
          }
        })}>Check previous transaction</button>
      )}
      {receipt && (
        <div className="review">
          <h2>Transaction receipt</h2>
          <code data-testid="receipt">{receipt}</code>
          {deployment.cluster === "devnet" && (
            <a href={`https://explorer.solana.com/tx/${receipt}?cluster=devnet`}>View on Solana Explorer</a>
          )}
        </div>
      )}
      <p role="status">{status}</p>
    </section>
  );
}
