"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Transaction } from "@stellar/stellar-sdk";
import { amount, check, NETWORK } from "../../lib/terms.ts";
import { rejectionReason } from "../../lib/exit/errors.ts";
import { checkSelection } from "../../lib/exit/rules.ts";
import type { Comparison, OwnerRequest } from "../../lib/exit/types.ts";
import { Amount } from "../figures";
import { Copy } from "../copy";
import type { useWallet } from "../wallet-ui";
import { offerCount, Offers, Review, TransactionHash } from "./offers";
import { SettlementDetails, Summary } from "./settled";
import { ValueId } from "../value-id";
import { Balances } from "./position";
import { Help, Term } from "../primitives";
import { DeskIcon, usePanelChange } from "../desk-workspace";
import { DebtShares, fetchJson, marketLabel, now, ProtocolBadge, RequestError, requestStatus, useElapsed, When } from "./shared";
import styles from "./exit.module.css";

export function OwnerSnapshot({ request }: { request: OwnerRequest }) {
  const elapsed = useElapsed(request.expiresAt);
  if (request.status === "settled" && request.selection && request.settlement) {
    return <SettlementDetails request={request}>
      <Snapshot request={request} />
    </SettlementDetails>;
  }
  return <>
    <div className="spread">
      <h3>Request summary</h3>
      <ProtocolBadge name={request.name} />
    </div>
    <Balances p={request} />
    <dl data-desk-metrics="" className={styles.rows}>
      <div><dt>Repayment cap</dt><dd><Amount raw={request.repaymentCap} asset="USDC" /></dd></div>
      <div><dt>Maximum payout</dt><dd><Amount raw={request.maxPayout} asset="XLM" /></dd></div>
      <div><dt><Term name="Est. remaining collateral" /></dt><dd><Amount raw={request.retained} asset="XLM" /></dd></div>
      <div><dt>Gross fee limit</dt><dd><Amount raw={request.maxFee} asset="XLM" /></dd></div>
      <div><dt>Expiry</dt><dd><When seconds={request.expiresAt} date /></dd></div>
    </dl>
    <details className={styles.disclosure}>
      <summary>Snapshot details</summary>
      <div className={styles.detailBody}><Snapshot request={request} /></div>
    </details>
    {(request.status !== "open" || elapsed) &&
      <Copy label="Copy request ID" caption="Copy request ID" value={request.id} variant="with-icon" />}
  </>;
}

function Snapshot({ request }: { request: OwnerRequest }) {
  return <>
    <dl className={styles.rows}>
      <div><dt>Protocol</dt><dd>{marketLabel(request.name)}</dd></div>
      <div><dt>Pool</dt><dd><ValueId label="Pool" value={request.pool} /></dd></div>
      <div><dt>Ledger</dt><dd>{request.ledger}</dd></div>
      <div><dt>Snapshot time</dt><dd><When seconds={request.asOf} date /></dd></div>
      <div><dt>Debt</dt><dd>{amount(request.debt)} USDC</dd></div>
      <div><dt>Collateral</dt><dd>{amount(request.collateral)} XLM</dd></div>
      <DebtShares value={request.debtShares} />
    </dl>
    {request.status !== "settled" && <p>Interest can change until settlement.</p>}
  </>;
}

function comparisonView(comparison: Comparison, order?: string[]) {
  if (!order && !comparison.offers.some(o => o.outcome === "waiting for accrual"))
    return { comparison, order: undefined };
  const added = comparison.offers.map(o => o.dealer).filter(dealer => !order?.includes(dealer));
  return { comparison, order: added.length ? [...(order ?? []), ...added] : order };
}

export function MyRequest({ request: r, busy, cancel, reload, restart, wallet, update }: {
  request: OwnerRequest; busy: boolean; cancel: () => void; reload: () => void; restart: () => void;
  wallet: ReturnType<typeof useWallet>; update: (next: OwnerRequest) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [view, setView] = useState<ReturnType<typeof comparisonView>>();
  const comparison = view?.comparison;
  const [uncertain, setUncertain] = useState(false);
  usePanelChange(wallet.status || wallet.error || uncertain || confirm || !!comparison);
  const elapsed = useElapsed(r.expiresAt);
  const status = requestStatus(r, elapsed);
  const s = r.selection;
  const { who, report, run } = wallet;
  const endpoint = "/api/requests";
  const send = <T,>(action: string, fields?: object) =>
    fetchJson<T>(endpoint, { action, borrower: who, id: r.id, ...fields });
  const attempt = { attempt: s?.id, txHash: s?.txHash };

  async function compare() {
    report("Checking current offers");
    try {
      const result = await send<{ comparison: Comparison }>("compare");
      setView(comparisonView(result.comparison));
      report("");
    } catch (error) {
      setView(undefined);
      throw error;
    }
  }

  async function transition(action: "select" | "submit" | "reprice" | "reconcile", fields: object) {
    let request: OwnerRequest | null;
    try {
      request = (await send<{ request: OwnerRequest }>(action, fields)).request;
    } catch (error) {
      // A response can disappear on either side of the CAS. Only a read
      // may resolve it. A fresh click must never retry an uncertain send.
      if (error instanceof RequestError && error.status < 500) throw error;
      const read = await fetchJson<{ request: OwnerRequest | null }>(endpoint, undefined, who).catch(() => undefined);
      request = read?.request ?? null;
      if (!request || (action === "submit" && request.status === "reviewing") ||
        (action === "select" && request.status === "open")) {
        setUncertain(true);
        throw new Error("Confirmation unavailable. Refresh to check the original request.");
      }
    }
    check(request.id === r.id && request.borrower === who, "Wrong request.");
    report("");
    setConfirm(false);
    update(request);
  }

  async function sign() {
    const signer = wallet.signing();
    check(s && s.enabled && r.borrower === who, "Review the selected offer.");
    report("Checking funding, position and fees");
    const { envelope } = await send<{ envelope: string }>("signing", attempt);
    const tx = new Transaction(envelope, NETWORK);
    check(!tx.signatures.length && tx.toXdr() === envelope, "Unexpected signing envelope.");
    checkSelection(tx, r, s, now());
    report("Review the selected close in your wallet");
    const signed = await signer.signEnvelope(tx, who);
    if (!signer.isCurrent()) return;
    checkSelection(signed, r, s, now());
    report("Submitting your signed close");
    await transition("submit", { ...attempt, envelope: signed.toXdr() });
  }

  const open = status === "Open", reviewing = status === "Reviewing";
  const path = "/request/" + r.id;
  // The initial response count includes declines. A comparison is the first
  // point at which the owner can distinguish an offer from a decline.
  const count = comparison ? offerCount(comparison) : r.responses ?? 0;
  const unit = comparison || !count ? "offer" : "response";
  const countLabel = count + " " + unit + (count === 1 ? "" : "s");
  const comparing = open && !uncertain && !!comparison;
  useEffect(() => {
    if (!comparing || !view || busy || confirm || !who || who !== r.borrower) return;
    const { comparison: current, order } = view;
    if (!current.offers.some(o => o.outcome === "waiting for accrual" &&
      (o.expiryLedger === undefined || current.ledger < o.expiryLedger))) return;

    // Only the read-only compare action may run silently. Never put the wallet
    // into its busy state or let a late read replace a manual refresh or review.
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && now() < r.expiresAt;
    const schedule = () => window.setTimeout(refresh, 5_000);
    async function refresh() {
      if (!active()) return;
      if (!document.hidden) {
        try {
          const { comparison: next } = await fetchJson<{ comparison: Comparison }>(endpoint,
            { action: "compare", borrower: who, id: r.id }, undefined, controller.signal);
          if (!active()) return;
          if (next.revision >= current.revision && next.ledger >= current.ledger && next.asOf >= current.asOf) {
            setView(previous => previous === view ? comparisonView(next, order) : previous);
            return;
          }
        } catch (error) {
          // Keep the last snapshot and its original freshness deadline on outages.
          if (error instanceof RequestError && error.status < 500) return;
        }
      }
      if (active()) timer = schedule();
    }
    let timer = schedule();
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [comparing, view, busy, confirm, who, r.id, r.borrower, r.expiresAt]);
  const privacy = <Help label="What dealers can see">
    The link shows your address and public request. Payout and fee limits stay private.
  </Help>;
  const copy = <Copy label="Copy dealer link" caption="Copy dealer link" value={path}
    disabled={busy} variant={count ? "secondary" : "primary"} />;
  const compareButton = <button className={"button wide " + (count ? "primary" : "secondary")}
    disabled={busy} onClick={() => run(compare)}>
    <DeskIcon name={comparison ? "refresh" : "market"} />{comparison ? "Refresh comparison" : "Compare offers"}
  </button>;
  return <div className={comparing ? styles.stack + " " + styles.compared : styles.stack}
    data-uncertain={uncertain || undefined}>
    <div className={"spread " + styles.requestHeading}>
      <div>
        <h3 tabIndex={-1} id="request-action">{uncertain ? "Status unknown" : reviewing ? "Review close" :
          status === "Rejected" ? "Not submitted" : status + " request"}</h3>
        {comparing && <span className={styles.countBadge}>{countLabel}</span>}
      </div>
      <button className={styles.refresh} type="button" disabled={busy} onClick={reload} aria-label="Refresh status">
        <DeskIcon name="refresh" /><span>Refresh status</span>
      </button>
    </div>
    {uncertain ? <p>Check status before continuing.</p> : open ? <>
      {!comparison && <>
        <div className={styles.invite}>
          <strong>{countLabel}</strong>
          <p>{count ? "Check which offers can settle now." : "Share your link with dealers to receive offers."}</p>
        </div>
        <dl className={styles.requestKey}>
          <dt>Request ID</dt>
          <dd><ValueId label="request ID" value={r.id} /></dd>
        </dl>
      </>}
      <div className={styles.actions}>
        {count ? compareButton : copy}
        {count ? copy : compareButton}
      </div>
      {comparison && <Offers comparison={comparison} order={view.order} cap={r.repaymentCap} busy={busy} select={hash => run(() =>
        transition("select", { hash, revision: comparison.revision }))} />}
    </> : reviewing && s ? <Review selection={s} expiresAt={r.expiresAt} busy={busy} sign={() => run(sign)}
      refresh={() => run(() => transition("reprice", attempt))} /> :
      status === "Pending" && s ? <>
        <p>Submission is unconfirmed. Check the original transaction before taking any other action.</p>
        <dl className={styles.rows}><TransactionHash hash={s.txHash} /></dl>
        <button className="button primary wide" disabled={busy}
          onClick={() => run(() => transition("reconcile", attempt))}>Check settlement</button>
      </> : status === "Settled" ? (s && r.settlement ? <Summary request={r} busy={busy}
        create={async () => (await send<{ artifact: object }>("evidence", { reviewed: true })).artifact} /> :
        <p role="status">Confirmation unavailable. Refresh to check the original request.</p>) :
        <>
          {status === "Rejected" && s ? <>
            <p role="status">{rejectionReason(r.rejection)}</p>
            <dl className={styles.rows}><TransactionHash hash={s.txHash} /></dl>
          </> : <p>{status === "Failed" ? "The transaction failed. A network fee may have been charged." :
            "No deal. This request is closed. Prior dealer authorizations can remain valid until ledger expiry."}</p>}
          <button className="button primary wide" disabled={busy} type="button" onClick={restart}>Review current position</button>
        </>}
    {!uncertain && (open || reviewing) && (confirm ? <>
      <p>Cancellation closes this request. It can’t revoke an existing authorization.</p>
      <div className="spread">
        <button type="button" className="button secondary danger" disabled={busy} onClick={cancel}>Confirm cancellation</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setConfirm(false)}>Keep open</button>
      </div>
    </> : <div className={styles.requestFooter}>
      {open && <div>
        <Link prefetch={false} href={path} className={styles.utility}>
          <DeskIcon name="link" />View dealer request
        </Link>
        {privacy}
      </div>}
      <button type="button" className={styles.cancel} disabled={busy}
        onClick={() => setConfirm(true)}>Cancel request</button>
    </div>)}
  </div>;
}
