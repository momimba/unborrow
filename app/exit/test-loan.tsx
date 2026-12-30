"use client";

import { useState } from "react";
import { amount, check } from "../../lib/terms.ts";
import { checkRecipient, reviewLoan, type LoanPreview } from "../../lib/exit/test-loan.ts";
import { AddressField, readClipboardText } from "../address-field";
import { Transaction } from "../links";
import type { useWallet } from "../wallet-ui";
import { fetchJson, now, RequestError, useElapsed, When } from "./shared";
import styles from "./exit.module.css";

const endpoint = "/api/test-loan";
export type OpenedLoan = { status: "confirmed"; hash: string; ledger: number; debtShares: string; collateralShares: string };
export type LoanResult = OpenedLoan | { status: "pending" | "failed"; hash: string };

export function PendingLoan({ hash, busy, recheck }: { hash: string; busy: boolean; recheck: () => void }) {
  return <div className={styles.stack}>
    <p>Confirmation pending. Check the original transaction before taking any other action.</p>
    <Transaction hash={hash} compact />
    <button className="button primary wide" disabled={busy} onClick={recheck}>Check loan</button>
  </div>;
}

export function TestLoan({ wallet, busy, opened }: {
  wallet: ReturnType<typeof useWallet>; busy: boolean; opened: (result: OpenedLoan) => Promise<void>;
}) {
  const { who: borrower, run, report } = wallet;
  const [active, setActive] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [preview, setPreview] = useState<(LoanPreview & { fee: string; end: number })>();
  const [pending, setPending] = useState("");
  const expired = useElapsed(preview && preview.end - 9);
  let error = "";
  try { if (recipient) checkRecipient(borrower, recipient); }
  catch (e) { error = (e as Error).message; }

  async function prepare() {
    report("Checking the accounts and simulating the loan");
    const result = await fetchJson<LoanPreview>(endpoint, { action: "prepare", borrower, recipient });
    const tx = reviewLoan(result, borrower, recipient, now());
    setPreview({ ...result, fee: tx.fee, end: Number(tx.timeBounds!.maxTime) });
    report("");
  }

  async function reconcile(hash: string, polls = 1) {
    for (let i = 0; i < polls; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 2000));
      const result = await fetchJson<LoanResult>(endpoint, { action: "status", borrower, recipient, hash });
      check(result.hash === hash, "Unexpected transaction hash.");
      if (result.status === "confirmed") return opened(result);
      if (result.status === "failed") {
        setPending("");
        setPreview(undefined);
        throw new Error("The loan transaction failed. A network fee may have been charged. " + hash);
      }
    }
    report("");
  }

  async function sign() {
    check(preview?.enabled && !expired, "Review the test loan again.");
    const tx = reviewLoan(preview, borrower, recipient, now());
    const signer = wallet.signing();
    report("Confirm the loan in your wallet");
    const signed = await signer.signEnvelope(tx, borrower);
    check(signer.isCurrent(), "Reconnect your wallet and review again.");
    const { hash } = preview;
    setPending(hash);
    report("Checking the original transaction");
    try {
      const result = await fetchJson<LoanResult>(endpoint, { action: "open", borrower, recipient, hash, envelope: signed.toXdr() });
      check(result.hash === hash, "Unexpected loan response.");
    } catch (e) {
      // Only a definitive refusal before dispatch can return to review.
      if (e instanceof RequestError && e.status < 500) {
        setPending("");
        setPreview(undefined);
        throw e;
      }
    }
    await reconcile(hash, 6);
  }

  if (!active) return <button type="button" className="button primary wide" disabled={busy}
    onClick={() => setActive(true)}>Open Test Loan</button>;
  if (pending) return <PendingLoan hash={pending} busy={busy} recheck={() => run(() => reconcile(pending))} />;
  return <div className={styles.stack}>
    <p>Deposit 285 XLM in Blend V2.1 and borrow 100 Testnet USDC. Send the USDC to another account you control.
      Your borrowing wallet must keep a zero USDC balance.</p>
    <div className={styles.lookup}>
      <AddressField id="loan-recipient" label="USDC recipient" value={recipient} disabled={busy || !!preview}
        invalid={!!error} describedBy={error ? "loan-recipient-error" : undefined}
        change={value => { setRecipient(value); wallet.clear(); }}
        paste={() => run(async () => {
          const value = await readClipboardText();
          checkRecipient(borrower, value);
          setRecipient(value);
        })} />
      {error && <p role="alert" id="loan-recipient-error" className={styles.error}>{error}</p>}
      {preview && <>
        <dl className={styles.rows}>
          <div><dt>Simulation ledger</dt><dd>{preview.ledger}</dd></div>
          <div><dt>Maximum fee</dt><dd>{amount(preview.fee)} XLM</dd></div>
          <div><dt>Valid until</dt><dd><When seconds={preview.end} /></dd></div>
        </dl>
        {!preview.enabled && <p role="status">Simulation only. Testnet submission is disabled.</p>}
      </>}
      {!preview || expired ? <button className="button primary wide" disabled={!recipient || !!error || busy}
        onClick={() => run(prepare)}>{expired ? "Refresh loan preview" : "Review test loan"}</button> :
        preview.enabled && <button className="button primary wide" disabled={busy}
          onClick={() => run(sign)}>Sign and open loan</button>}
    </div>
    <button className="text-button" type="button" disabled={busy} onClick={() => {
      if (preview) setPreview(undefined);
      else setActive(false);
      wallet.clear();
    }}>Back</button>
  </div>;
}
