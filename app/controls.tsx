"use client";

import type { ReactNode } from "react";
import type { Quote, Snapshot } from "../lib/terms.ts";
import { deskClient } from "./desk-client";
import { quoteHash } from "../lib/codec.ts";
import { Copy } from "./copy";
import { Amount, Digits } from "./figures";
import { Transaction } from "./links";
import { ValueId } from "./value-id";
import { Accordion } from "./primitives";
import type { useWallet } from "./wallet-ui";

export function Observation({ title, data }: { title: string; data: Snapshot }) {
  return <section className="observation">
    <h3>{title}</h3>
    <dl className="detail-list">
      <div><dt>Ledger</dt><dd><code>L{data.ledger}</code></dd></div>
      <div><dt>USDC debt</dt><dd><Amount raw={data.debt} asset="USDC" /></dd></div>
      <div><dt>Raw debt shares</dt><dd><Digits value={data.debtShares} /></dd></div>
      <div><dt>Debt index</dt><dd><Digits value={data.dRate} /></dd></div>
      <div><dt>Raw collateral shares</dt><dd><Digits value={data.collateralShares} /></dd></div>
      {data.bRate && <div><dt>XLM supply index</dt><dd><Digits value={data.bRate} /></dd></div>}
      <div><dt>Borrower XLM</dt><dd><Amount raw={data.borrower.xlm} asset="XLM" /></dd></div>
      <div><dt>Borrower USDC in base units</dt><dd><Digits value={data.borrower.usdc} /></dd></div>
      <div><dt>Dealer XLM</dt><dd><Amount raw={data.dealer.xlm} asset="XLM" /></dd></div>
      <div><dt>Dealer USDC</dt><dd><Amount raw={data.dealer.usdc} asset="USDC" /></dd></div>
    </dl>
    <Xdr label="Position XDR" data={data.positionXdr} />
  </section>;
}

export function Xdr({ label, data }: { label: string; data: string }) {
  return <div className="xdr">
    <div className="spread">{label}<Copy label={"Copy " + label} value={data} /></div>
    <p>{data}</p>
  </div>;
}

export function QuoteDetails({ quote: q, transaction, hideExpiry, children }: {
  quote: Quote; transaction?: string; hideExpiry?: boolean; children?: ReactNode;
}) {
  const t = q.terms;
  const proof = q.state === "SETTLED" ? q.proof : undefined;
  const fee = proof?.networkFee;
  return <div className="quote-details">
    <dl className="parties">
      <div><dt>Borrower</dt><dd><ValueId value={t.borrower} label="borrower address" /></dd></div>
      <div><dt>Dealer</dt><dd><ValueId value={t.dealer} label="dealer address" /></dd></div>
    </dl>
    {children}
    <Accordion title="Terms and contracts">
      <dl className="detail-list">
        <div><dt>Repayment cap</dt><dd><Amount raw={t.cap} asset="USDC" /></dd></div>
        <div><dt>Agreed payout</dt><dd><Amount raw={t.payout} asset="XLM" /></dd></div>
        <div><dt>Debt shares (raw)</dt><dd><Digits value={t.debtShares} /></dd></div>
        {!hideExpiry && <div><dt>Expiry ledger</dt><dd><code>L{t.expiryLedger}</code></dd></div>}
        <div><dt>Nonce</dt><dd><ValueId value={t.nonce} label="quote nonce" /></dd></div>
        <div><dt>Quote hash</dt><dd><ValueId value={quoteHash(t)} label="quote hash" /></dd></div>
        {Object.entries({ "Guard contract": t.guard, "Lending pool": t.pool, USDC: t.debtAsset, XLM: t.collateralAsset })
          .map(([label, contract]) => <div key={label}>
            <dt>{label}</dt><dd><ValueId value={contract} label={label} contract /></dd>
          </div>)}
      </dl>
    </Accordion>
    {(q.signedAt || q.atDraft) && <Accordion title="Position snapshots">
      {q.signedAt ? <Observation title="At dealer signature" data={q.signedAt} /> :
        q.atDraft && <Observation title="Initial snapshot" data={q.atDraft} />}
      {q.before && <Observation title="Before borrower signature" data={q.before} />}
      {proof && <Observation title="After settlement" data={proof.after} />}
      {q.rejection && <>
        <Observation title="Before simulation" data={q.rejection.before} />
        <Observation title="After simulation" data={q.rejection.after} />
      </>}
    </Accordion>}
    <Accordion title="XDR verification">
      <p>{q.signedEntry ? "The dealer signature, expiry and contract calls match the draft." :
        "The draft specifies the guard, loan position and dealer transfer."}</p>
      <Xdr label="Unsigned authorization XDR" data={q.unsignedEntry} />
      {q.signedEntry && <Xdr label="Dealer authorization XDR" data={q.signedEntry} />}
      {transaction && <Xdr label="Prepared transaction XDR" data={transaction} />}
      {proof && <div className="xdr">
        <div className="spread">Confirmed transaction
          <Copy value={proof.txHash} label="Copy transaction hash" variant="icon" />
        </div>
        <Transaction hash={proof.txHash} compact />
      </div>}
      {fee && <dl className="detail-list">
        <div><dt>Fee payer</dt><dd><ValueId value={fee.payer} label="fee payer" /></dd></div>
        <div><dt>Initial debit</dt><dd><Amount raw={fee.debitStroops} asset="XLM" /></dd></div>
        <div><dt>Fee refund</dt><dd><Amount raw={fee.refundStroops} asset="XLM" /></dd></div>
        <div><dt>Network fee</dt><dd><Amount raw={fee.stroops} asset="XLM" /></dd></div>
      </dl>}
    </Accordion>
  </div>;
}

export function Cancellation({ quote, wallet, setQuote }: {
  quote: Quote;
  wallet: ReturnType<typeof useWallet>;
  setQuote: (next: Quote) => void;
}) {
  const { who, busy, run, report } = wallet;
  const c = quote.cancellation;
  if (c) return <div className="cancellation">
    <div className="spread">Loan open <code>L{c.ledger}</code></div>
    <div className="spread">Dealer network fee <Amount raw={c.fee} asset="XLM" compact /></div>
    <Transaction hash={c.txHash} compact />
  </div>;
  if (quote.state !== "DEALER_SIGNED" || who !== quote.terms.dealer) return null;
  return <div className="cancellation">
    <span>Dealer pays the cancellation fee</span>
    <button type="button" className="button danger" disabled={busy} onClick={() => run(async () => {
      setQuote(await deskClient().cancelQuote(quote, who, report, wallet.signing().signEnvelope));
    })}>Cancel quote</button>
  </div>;
}
