"use client";

import { useEffect, useRef, useState } from "react";
import { SponsoredWithdrawal } from "./sponsored-withdrawal";
import type { DemoDeployment } from "../lib/deployment";
import {
  lookupSponsoredEnrollment, newEnrollmentDraft, SponsorRequestError, submitSponsoredEnrollment,
  type EnrollmentDraft,
} from "../lib/sponsored-enrollment";

export function SponsoredEnrollment({ deployment, endpoint }: { deployment: DemoDeployment; endpoint: string }) {
  const storageKey = `solqkit:sponsor:${deployment.cluster}:${deployment.programId}:${endpoint}`;
  const [draft, setDraft] = useState<EnrollmentDraft>();
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const receipt = draft?.attempt?.receipt;
  const ready = receipt?.state === "finalized" || receipt?.state === "already-enrolled";

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(storageKey);
      if (stored) setDraft(JSON.parse(stored));
      setLoaded(true);
    } catch {
      setMessage("This browser could not read the saved enrollment.");
    }
  }, [storageKey]);

  function save(next: EnrollmentDraft) {
    sessionStorage.setItem(storageKey, JSON.stringify(next));
    setDraft(next);
  }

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
      setBusy(false);
      flight.current = false;
    }
  }

  async function enroll() {
    if (location.origin !== deployment.origin) throw new Error(`Open this demo at ${deployment.origin}.`);
    const prepared = draft ?? await newEnrollmentDraft(deployment);
    if (!draft) save(prepared);
    const previous = prepared.attempt;
    const terminal = previous?.receipt?.state === "failed" || previous?.receipt?.state === "expired";
    const id = !previous || terminal ? crypto.randomUUID() : previous.id;
    const result = await submitSponsoredEnrollment(endpoint, deployment, prepared, id, () => {
      // The ID survives a lost response. The assertion stays in the call only.
      save({ ...prepared, attempt: { id } });
      setMissing(false);
    });
    save({ ...prepared, attempt: { id, receipt: result } });
  }

  async function check() {
    if (!draft?.attempt) return;
    const { id } = draft.attempt;
    try {
      const result = await lookupSponsoredEnrollment(endpoint, draft, id);
      save({ ...draft, attempt: { id, receipt: result } });
      setMissing(false);
    } catch (error) {
      if (error instanceof SponsorRequestError && error.status === 404) {
        setMissing(true);
        setMessage("The sponsor has no receipt yet. You can resume using the same request.");
        return;
      }
      throw error;
    }
  }

  const canEnroll = !draft?.attempt || missing || receipt?.state === "failed" || receipt?.state === "expired";
  return (
    <>
      <section className="panel" aria-label="Sponsored wallet enrollment">
        <h2>{ready ? "Your wallet is ready" : "Create a wallet with sponsored fees"}</h2>
        {draft && (
          <dl>
            <div><dt>Wallet address</dt><dd>{draft.wallet}</dd></div>
            <div><dt>Wallet authority</dt><dd>{draft.authority}</dd></div>
          </dl>
        )}
        {receipt?.signature && (
          <div className="review">
            <h2>Enrollment receipt</h2>
            <code data-testid="enrollment-signature">{receipt.signature}</code>
            {deployment.cluster === "devnet" && (
              <a href={`https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`}>View on Solana Explorer</a>
            )}
          </div>
        )}
        {loaded && canEnroll && !ready && (
          <button disabled={busy} onClick={() => void run(enroll)}>
            {draft?.attempt ? "Resume enrollment" : "Create sponsored wallet"}
          </button>
        )}
        {draft?.attempt && !ready && !canEnroll && (
          <button disabled={busy} onClick={() => void run(check)}>Check enrollment</button>
        )}
        <p role="status">
          {message || (busy ? "Waiting for enrollment…" :
            receipt?.state === "pending" ? "Waiting for Solana finality." :
            receipt?.state === "failed" || receipt?.state === "expired" ? `Enrollment ${receipt.state}.` : "")}
        </p>
      </section>
      {ready && draft && <SponsoredWithdrawal deployment={deployment} endpoint={endpoint} wallet={draft} />}
    </>
  );
}
