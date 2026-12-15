"use client";

import { useEffect, useRef, useState } from "react";
import type { DemoDeployment } from "../lib/deployment";
import { SponsorRequestError, type EnrollmentDraft } from "../lib/sponsored-enrollment";
import {
  lookupSponsoredWithdrawal, reviewSponsoredWithdrawal, submitSponsoredWithdrawal,
  type WithdrawalReceipt, type WithdrawalRequest, type WithdrawalReview,
} from "../lib/sponsored-withdrawal";

type SavedWithdrawal = {
  review: WithdrawalReview;
  attempt?: { id: string; receipt?: WithdrawalReceipt };
};

const emptyRequest = { mint: "", recipient: "", amount: "" };

export function SponsoredWithdrawal({
  deployment, endpoint, wallet,
}: { deployment: DemoDeployment; endpoint: string; wallet: EnrollmentDraft }) {
  const storageKey = `solqkit:sponsor:withdrawal:${deployment.cluster}:${deployment.programId}:${wallet.wallet}`;
  const [request, setRequest] = useState<WithdrawalRequest>(emptyRequest);
  const [saved, setSaved] = useState<SavedWithdrawal>();
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const flight = useRef(false);
  const receipt = saved?.attempt?.receipt;
  const finished = receipt?.state === "finalized" || receipt?.state === "failed" || receipt?.state === "expired";

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(storageKey);
      if (stored) setSaved(JSON.parse(stored));
      setLoaded(true);
    } catch {
      setMessage("This browser could not read the saved withdrawal.");
    }
  }, [storageKey]);

  async function run(work: () => Promise<void>) {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The sponsor request failed.");
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  function save(next: SavedWithdrawal) {
    sessionStorage.setItem(storageKey, JSON.stringify(next));
    setSaved(next);
  }

  function edit() {
    if (saved) {
      const { mint, recipient, amount } = saved.review.transfer;
      setRequest({ mint, recipient, amount });
    }
    sessionStorage.removeItem(storageKey);
    setSaved(undefined);
    setMissing(false);
    setMessage("");
  }

  async function review() {
    const fields = { mint: request.mint.trim(), recipient: request.recipient.trim(), amount: request.amount.trim() };
    save({ review: await reviewSponsoredWithdrawal(endpoint, deployment, wallet, fields) });
  }

  async function approve() {
    if (!saved) return;
    const { mint, recipient, amount } = saved.review.transfer;
    // Refresh the nonce and expiry for the exact transfer already shown to the user.
    const fresh = await reviewSponsoredWithdrawal(endpoint, deployment, wallet, { mint, recipient, amount });
    if (fresh.transfer.amountAtoms !== saved.review.transfer.amountAtoms) throw new Error("The token amount changed. Review it again.");
    const id = saved.attempt?.id ?? crypto.randomUUID();
    const result = await submitSponsoredWithdrawal(endpoint, wallet, fresh, id, () => {
      save({ review: fresh, attempt: { id } });
      setMissing(false);
    });
    save({ review: fresh, attempt: { id, receipt: result } });
  }

  async function check() {
    if (!saved?.attempt) return;
    const { id } = saved.attempt;
    try {
      const result = await lookupSponsoredWithdrawal(endpoint, wallet, saved.review, id);
      save({ review: saved.review, attempt: { id, receipt: result } });
      setMissing(false);
    } catch (error) {
      if (error instanceof SponsorRequestError && error.status === 404) {
        setMissing(true);
        setMessage("The sponsor has no receipt yet. You can resume the same withdrawal.");
        return;
      }
      throw error;
    }
  }

  const transfer = saved?.review.transfer;
  return (
    <section className="panel" aria-label="Sponsored withdrawal">
      <h2>Withdraw tokens</h2>
      {loaded && !transfer && (
        <form onSubmit={(event) => { event.preventDefault(); void run(review); }}>
          <p>Fund the wallet’s associated token account and set up the recipient’s token account for the same mint.</p>
          <div className="withdrawal-fields">
            <label>Token mint
              <input required autoComplete="off" spellCheck={false} value={request.mint}
                onChange={(event) => setRequest({ ...request, mint: event.target.value })} />
            </label>
            <label>Recipient wallet
              <input required autoComplete="off" spellCheck={false} value={request.recipient}
                onChange={(event) => setRequest({ ...request, recipient: event.target.value })} />
            </label>
            <label>Amount in tokens
              <input required inputMode="decimal" autoComplete="off" value={request.amount}
                onChange={(event) => setRequest({ ...request, amount: event.target.value })} />
            </label>
          </div>
          <button disabled={busy} type="submit">Review sponsored withdrawal</button>
        </form>
      )}
      {transfer && (
        <>
          <dl>
            <div><dt>Amount</dt><dd>{transfer.amount} tokens</dd></div>
            <div><dt>Mint</dt><dd>{transfer.mint}</dd></div>
            <div><dt>Source token account</dt><dd>{transfer.source}</dd></div>
            <div><dt>Recipient</dt><dd>{transfer.recipient}</dd></div>
            <div><dt>Destination token account</dt><dd>{transfer.destination}</dd></div>
          </dl>
          {(!saved?.attempt || missing) && (
            <button disabled={busy} onClick={() => void run(approve)}>Approve sponsored withdrawal</button>
          )}
          {saved?.attempt && !finished && !missing && (
            <button disabled={busy} onClick={() => void run(check)}>Check withdrawal receipt</button>
          )}
          {(!saved?.attempt || finished) && (
            <button disabled={busy} onClick={edit}>{finished ? "Review another withdrawal" : "Edit withdrawal"}</button>
          )}
        </>
      )}
      {receipt && (
        <div className="review">
          <h2>Withdrawal receipt</h2>
          <code data-testid="withdrawal-signature">{receipt.signature}</code>
          {deployment.cluster === "devnet" && (
            <a href={`https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`}>View withdrawal on Solana Explorer</a>
          )}
        </div>
      )}
      <p role="status">
        {message || (busy ? "Waiting for the sponsor…" : receipt ? `Withdrawal ${receipt.state}.` : "")}
      </p>
    </section>
  );
}
