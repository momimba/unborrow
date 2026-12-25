"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { checkCloseTx, verifyDraft, verifySigned } from "../../../lib/auth.ts";
import { call, type Prepared, review, reviewForSigning } from "../../../lib/client.ts";
import { quoteHash } from "../../../lib/codec.ts";
import { collateralAfter } from "../../../lib/collateral.ts";
import type { Receipt } from "../../../lib/receipts.ts";
import { check, earliestReview, type Quote } from "../../../lib/terms.ts";
import { submit } from "../../../lib/submit.ts";
import { Cancellation } from "../../controls";
import DeskCard from "../../desk-raster";
import { SettlementLink } from "../../links";
import { DottedTooltip } from "../../primitives";
import { ConnectWallet, StatusText, useConnection, useWallet } from "../../wallet-ui";
import { QuoteLoading, Review } from "./review";
import styles from "./review.module.css";

export function BorrowerQuote({ id }: { id: string }) {
  const { revision } = useConnection();
  const hashes = useSearchParams().getAll("tx");
  if (hashes.length > 1 || (hashes.length === 1 && !/^[a-f0-9]{64}$/.test(hashes[0]))) {
    return <DeskCard as="section" className={styles.blank}>
      <h1>Quote unavailable</h1>
      <div role="alert">Invalid transaction hash</div>
    </DeskCard>;
  }
  return <BorrowerReview key={revision} id={id} pointer={hashes[0]} />;
}

async function settledQuote(q: Quote, hash?: string): Promise<Quote> {
  const p = q.proof;
  check(q.state === "SETTLED" && p && p.txHash === q.pendingHash && (!hash || p.txHash === hash) &&
    /^[a-f0-9]{64}$/.test(p.txHash) && p.quoteHash === quoteHash(q.terms) &&
    p.payout === q.terms.payout && p.after.debt === "0" && p.after.debtShares === "0" &&
    Number.isSafeInteger(p.ledger) && p.ledger > 0 && p.after.ledger >= p.ledger &&
    BigInt(p.debtSpent) > 0n && BigInt(p.refund) >= 0n && BigInt(p.debtSpent) + BigInt(p.refund) === BigInt(q.terms.cap),
    "Settlement confirmation mismatch.");
  // Older quotes lack the execution index. Only the matching public receipt
  // can supply the actual remainder. Never substitute a pre-sign estimate.
  const r = p.collateral ? undefined : await call<Receipt>("/api/receipts/" + p.txHash).catch(() => undefined);
  if (r) check(r.txHash === p.txHash && r.quoteHash === p.quoteHash && r.ledger === p.ledger &&
    r.residualDebt === "0" && r.residualShares === "0" && r.payout === p.payout &&
    r.debtSpent === p.debtSpent && r.refund === p.refund && r.fee === p.fee,
    "Settlement receipt mismatch.");
  const c = p.collateral ?? r?.collateral;
  if (c) {
    const expected = collateralAfter(BigInt(c.sharesBefore), BigInt(c.bRate), BigInt(p.payout));
    check((!q.before || q.before.collateralShares === c.sharesBefore) && c.sharesLeft === p.after.collateralShares &&
      c.sharesBurned === expected.sharesBurned && c.sharesLeft === expected.sharesLeft && c.remaining === expected.remaining,
      "Settlement collateral mismatch.");
  }
  return r ? { ...q, proof: { ...p, collateral: r.collateral, networkFee: r.networkFee } } : q;
}

function issue(message: string) {
  if (/declined|refused|denied/i.test(message)) return "Signature declined";
  if (/network|switch Varial/i.test(message) && /Varial/.test(message)) return "Switch to Stellar Testnet";
  if (/account changed/i.test(message)) return "Wallet account changed";
  if (/exceeds the signed cap/i.test(message)) return "Repayment cap exceeded. New quote required";
  if (/expired|expires before/i.test(message)) return "Quote expired. New quote required";
  if (/cancelled/i.test(message)) return "Quote cancelled. New quote required";
  if (/changed|mismatch/i.test(message)) return "Terms changed. New quote required";
  if (/accru|wait for ledger/i.test(message)) return "Waiting for accrual";
  return message;
}

function BorrowerReview({ id, pointer }: { id: string; pointer?: string }) {
  const path = "/api/quotes/" + encodeURIComponent(id);
  const wallet = useWallet();
  const { who, busy, run, report } = wallet;
  const { disconnect } = useConnection();
  const [q, setQuote] = useState<Quote>();
  const [ledger, setLedger] = useState<number>();
  const [loadError, setLoadError] = useState("");
  const [prepared, setPrepared] = useState<Prepared & { maxFee: string }>();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(pointer);
  const expectedHash = useRef(pointer);
  const terms = useRef<string | undefined>(undefined);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const data = await call<{ quote: Quote; ledger?: number }>(path);
    if (signal?.aborted) return;
    const next = data.quote;
    check(next.id === id, "Wrong quote ID.");
    if (next.signedEntry || next.state === "DEALER_SIGNED" || next.state === "SETTLED") verifySigned(next);
    else verifyDraft(next);
    const digest = quoteHash(next.terms);
    check(!terms.current || terms.current === digest, "Quote terms changed.");
    terms.current = digest;
    const checked = next.state === "SETTLED" ? await settledQuote(next, expectedHash.current) : next;
    if (signal?.aborted) return;
    setQuote(checked);
    setLedger(data.ledger);
    setPrepared(undefined);
    setLoadError("");
  }, [path, id]);

  const earliest = q?.signedAt && earliestReview(q, q.signedAt);
  const signed = q?.state === "DEALER_SIGNED";
  const waiting = signed && earliest !== undefined && ledger !== undefined && ledger < earliest;
  const active = signed && q.terms.borrower === who;
  const canCancel = signed && q.terms.dealer === who;

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal).catch(e => { if (!controller.signal.aborted) setLoadError(e.message); });
    return () => controller.abort();
  }, [refresh]);

  // Follow the mandatory accrual window without replacing a reviewed transaction.
  useEffect(() => {
    if (!waiting || busy || prepared || loadError || attempt) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      refresh(controller.signal).catch(e => { if (!controller.signal.aborted) setLoadError(e.message); });
    }, 4200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [waiting, busy, prepared, loadError, attempt, q, refresh]);

  async function simulate(quote: Quote) {
    report("Checking debt");
    const next = await call<Prepared>(path, { action: "prepare" });
    const tx = review(quote, next);
    setQuote(next.quote);
    setLedger(next.quote.simulationLedger);
    setPrepared({ ...next, maxFee: tx.fee });
    report("");
  }

  async function sign(quote: Quote, reviewed: Prepared) {
    report("Checking quote");
    const tx = await reviewForSigning(quote, reviewed).catch(async error => {
      setPrepared(undefined);
      await refresh().catch(() => undefined);
      throw error;
    });
    report("Awaiting wallet approval");
    const signedTx = await wallet.signing().signEnvelope(tx, who);
    checkCloseTx(signedTx, quote);
    // A prepared hash alone doesn't establish submission. Save only the
    // public pointer when the signed envelope actually enters submit().
    const hash = reviewed.quote.pendingHash!;
    const url = new URL(location.href);
    url.searchParams.set("tx", hash);
    window.history.replaceState(null, "", url);
    expectedHash.current = hash;
    setAttempt(hash);
    setSending(true);
    report("Confirming transaction");
    try {
      const receipt = await submit(signedTx, () => {}).catch(error => {
        const message = error instanceof Error ? error.message : "";
        if (message.startsWith(`Testnet rejected ${hash}: ERROR `)) setFailure("Transaction rejected");
        if (message.startsWith(`Testnet transaction ${hash} failed at ledger `)) setFailure("Settlement failed");
        throw error;
      });
      report("Verifying receipt");
      const data = await call<{ quote: Quote }>(path, { action: "confirm", hash: receipt.txHash });
      check(data.quote.id === id && data.quote.signedEntry === quote.signedEntry &&
        quoteHash(data.quote.terms) === terms.current, "Settlement confirmation mismatch.");
      setQuote(await settledQuote(data.quote, hash));
      setPrepared(undefined);
      report("");
    } finally { setSending(false); }
  }

  const recheck = <button className="button primary wide" type="button" disabled={busy}
    onClick={() => run(() => refresh())}>{busy ? "Checking status" : "Re-check status"}</button>;
  if (!q && !loadError) return <QuoteLoading />;
  if (!q) return <DeskCard as="section" className={styles.blank}>
    <h1>Quote unavailable</h1>
    <div role="alert"><StatusText message={issue(loadError)} /></div>
    {attempt && <SettlementLink hash={attempt} />}
    {recheck}
  </DeskCard>;

  const settled = q.state === "SETTLED";
  const pending = signed && attempt;
  const wrongAccount = who && (signed || q.cancellation) && who !== q.terms.dealer && who !== q.terms.borrower;
  const reload = !pending && !settled && !wrongAccount && (who && signed ?
    <button className="text-button" type="button" disabled={busy} onClick={() => disconnect()}>Disconnect</button> :
    (signed || q.state === "OPEN") &&
      <button className="text-button" type="button" disabled={busy} onClick={() => run(() => refresh())}>Refresh quote</button>);
  const message = issue(wallet.error || loadError);
  const needsQuote = message.includes("New quote required");
  const inactive = q.state === "CANCELLED" || q.state === "EXPIRED";
  const code = q.rejection?.error.match(/#\d+/)?.[0];
  const note = !settled && <>
    {wrongAccount && !pending && <span className="notice error" role="alert">Wrong borrower account</span>}
    {!pending && message && !(inactive && needsQuote) &&
      <span className="notice error" role="alert"><StatusText message={message} /></span>}
    {waiting && !canCancel && !pending && <span role="timer">Next check <code>L{earliest}</code></span>}
    {(canCancel || q.cancellation) && !pending && <Cancellation quote={q} wallet={wallet} setQuote={setQuote} />}
    {q.rejection && <div className="spread">
      <span>RPC simulation <code>L{q.rejection.ledger}</code></span>
      <DottedTooltip tip={q.rejection.error}>Blocked {code && <code>{code}</code>}</DottedTooltip>
    </div>}
    {canCancel && wallet.status && <span role="status"><StatusText message={wallet.status} /></span>}
  </>;

  let action;
  if (pending) {
    action = sending ? <button className="button primary wide" disabled type="button"><span role="status">{wallet.status}</span></button> :
      failure ? <a href={"/quote/" + encodeURIComponent(id)} className="button primary wide">Review again</a> : recheck;
  } else if (wrongAccount) {
    action = <button className="button primary wide" type="button" disabled={busy} onClick={() => disconnect()}>Disconnect wallet</button>;
  } else if ((signed || q.cancellation) && !who && !needsQuote) {
    action = <ConnectWallet busy={busy} />;
  } else if (q.state === "CANCELLED" && who === q.terms.borrower) {
    action = <button type="button" className="button secondary wide" disabled={busy} onClick={() => run(async () => {
      try { await call(path, { action: "prepare" }); }
      finally { await refresh(); }
    })}>Simulate execution</button>;
  } else if (active && !needsQuote) {
    action = <button className="button primary wide" type="button" disabled={busy || waiting}
      onClick={() => run(() => prepared ? sign(q, prepared) : simulate(q))}>
      {busy && wallet.status ? wallet.status : prepared ? "Sign and submit" : "Check debt and simulate"}
    </button>;
  }

  return <Review quote={q} ledger={ledger} waiting={waiting} attempt={pending || undefined}
    status={pending && !sending ? failure || "Confirmation pending" : undefined}
    reload={reload} maxFee={prepared?.maxFee} transaction={prepared?.transaction} note={note}>
    {action}
  </Review>;
}
