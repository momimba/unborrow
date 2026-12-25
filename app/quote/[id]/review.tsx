import Link from "next/link";
import type { ReactNode } from "react";
import type { Quote } from "../../../lib/terms.ts";
import { QuoteDetails } from "../../controls";
import DeskCard from "../../desk-raster";
import { CompactFigures } from "../../figures";
import { SettlementCheck } from "../../icons";
import { SettlementLink } from "../../links";
import { FundingLine, Position, ReviewTerms, SettledQuote } from "../../position";
import panel from "../../position.module.css";
import { Accordion } from "../../primitives";
import { RecordPage } from "../../record";
import styles from "./review.module.css";

const states = {
  OPEN: "Awaiting dealer", DEALER_SIGNED: "Dealer signed", SETTLED: "Settled",
  CANCELLED: "Cancelled", EXPIRED: "Expired",
};

export function QuoteLoading() {
  return <DeskCard className={styles.loading}><span role="status">Loading quote</span></DeskCard>;
}

type ReviewProps = {
  quote: Quote;
  ledger?: number;
  preview?: boolean;
  attempt?: string;
  status?: string;
  waiting?: boolean;
  maxFee?: string;
  transaction?: string;
  reload?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
};

export function Review({ quote: q, ledger, preview, attempt, status, waiting, maxFee, transaction, reload, note, children }: ReviewProps) {
  const proof = q.state === "SETTLED" ? q.proof : undefined;
  const inactive = q.state === "CANCELLED" || q.state === "EXPIRED";
  const sample = q.before ?? q.signedAt ?? q.atDraft;
  const badge = status ?? (waiting ? "Awaiting accrual" : states[q.state]);
  return <CompactFigures><RecordPage compact title={proof ?
    <span className={styles.settled}><SettlementCheck />Settled quote</span> : "Review quote"}
    description={preview ? "Read-only fixture" : undefined}
    actions={!proof && !attempt && reload}>
    <DeskCard as="section" className={"sheet " + panel.card} aria-label="Settlement review" data-state={attempt ? "PENDING" : q.state}>
      {!proof && <div className={panel.heading}>
        <span className={"tag " + (inactive ? "inactive" : "")}>{badge}</span>
        {inactive ? <span>New quote required</span> : ledger !== undefined &&
          <span>Ledger <code>{ledger}</code></span>}
      </div>}
      <Position payout={q.terms.payout} sample={sample} inactive={inactive}
        settled={proof && { collateral: proof.collateral,
          residualDebt: proof.after.debt, residualShares: proof.after.debtShares }} />
      {proof ? <SettledQuote result={proof} terms={q.terms} /> : <>
        <ReviewTerms cap={q.terms.cap} expiry={q.terms.expiryLedger}
          maxFee={maxFee} inactive={inactive} />
        {!inactive && attempt && <FundingLine><SettlementLink hash={attempt} /></FundingLine>}
      </>}
      {note && <div className={styles.note}>{note}</div>}
      {(proof || children) && <div className={panel.slot}>
        {proof ? <Link prefetch={false} className="button primary wide" href={"/receipt/" + proof.txHash}>Receipt</Link> : children}
      </div>}
      <Accordion title="Quote details">
        <QuoteDetails quote={q} transaction={transaction} hideExpiry={!!proof} />
      </Accordion>
    </DeskCard>
  </RecordPage></CompactFigures>;
}
