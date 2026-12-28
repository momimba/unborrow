import Link from "next/link";
import type { ReactNode } from "react";
import { filmedReceiptHash, type Receipt } from "../lib/receipts.ts";
import { amount, RATE } from "../lib/terms.ts";
import { v2, v21 } from "../lib/exit/market.ts";
import { ice } from "../lib/on-ice.ts";
import { Copy } from "./copy";
import DeskCard from "./desk-raster";
import { Amount, CompactFigures, Digits } from "./figures";
import { Identifier, newTab } from "./links";
import { ValueId } from "./value-id";
import { Position, SettlementTerms } from "./position";
import panel from "./position.module.css";
import { Accordion, DottedTooltip, Help, Term } from "./primitives";
import { BalanceTable, Field, rawShares, RecordPage } from "./record";
import record from "./record.module.css";
import styles from "./receipt.module.css";

function Balances({ result: r }: { result: Receipt }) {
  const c = r.collateral;
  const before = BigInt(c.sharesBefore) * BigInt(c.bRate) / RATE;
  return <BalanceTable title="Loan position" rows={[
    { label: "USDC debt", asset: "USDC", before: amount(r.debtSpent), after: amount(r.residualDebt) },
    { label: <DottedTooltip tip="Both values use the XLM supply index at settlement.">XLM collateral</DottedTooltip>,
      asset: "XLM", before: amount(before), after: amount(c.remaining) },
    { label: "Raw debt shares", before: rawShares(r.terms.debtShares), after: rawShares(r.residualShares) },
    { label: "Raw collateral shares", before: rawShares(c.sharesBefore), after: rawShares(c.sharesLeft) },
  ]} />;
}

function Charges({ result: r }: { result: Receipt }) {
  const fee = r.networkFee;
  return <>
    <dl className={record.fields}>
      <Field label="USDC repaid"><Amount raw={r.debtSpent} asset="USDC" /></Field>
      <Field label="Dealer refund"><Amount raw={r.refund} asset="USDC" /></Field>
      <Field label="Paid to dealer"><Amount raw={r.payout} asset="XLM" /></Field>
    </dl>
    <dl className={record.fields}>
      <Field label={<Term name="Network fee" />}><Amount raw={fee.stroops} asset="XLM" /></Field>
      <Field label="Fee payer">{fee.feeBump ? "Fee sponsor" : "Borrower"}</Field>
      <Field label="Fee refund"><Amount raw={fee.refundStroops} asset="XLM" /></Field>
      {fee.rentStroops !== undefined && <Field label="Storage rent included"><Amount raw={fee.rentStroops} asset="XLM" /></Field>}
    </dl>
  </>;
}

function Verification({ result: r }: { result: Receipt }) {
  const t = r.terms;
  return <>
    <dl className={record.fields}>
      <Field label="Raw collateral shares burned"><Digits value={rawShares(r.collateral.sharesBurned)} /></Field>
      <Field label="Debt index"><Digits value={r.rate} /></Field>
      <Field label="Supply index"><Digits value={r.collateral.bRate} /></Field>
    </dl>
    <h2>Verification</h2>
    <p>{r.verificationSource === "saved_archive" ? "Archived XDR" : "Finalized XDR"} confirms both signatures, transfers and pool balances.</p>
    <dl className={styles.verification}>
      <Field label="Settlement ledger"><code>L{r.ledger}</code></Field>
      <Field label="Transaction hash">
        <code><Identifier value={r.txHash} /></code><Copy label="Copy transaction hash" value={r.txHash} variant="icon" />
      </Field>
      <Field label="Quote hash">
        <code><Identifier value={r.quoteHash} /></code><Copy label="Copy quote hash" value={r.quoteHash} variant="icon" />
      </Field>
      <Field label="Borrower"><ValueId label="borrower" value={t.borrower} /></Field>
      <Field label="Dealer"><ValueId label="dealer" value={t.dealer} /></Field>
      <Field label="Payer account"><ValueId label="payer account" value={r.networkFee.payer} /></Field>
      <Field label="Guard contract"><ValueId label="Guard contract" value={t.guard} contract /></Field>
      <Field label="Lending pool"><ValueId label="lending pool" value={t.pool} contract /></Field>
      <Field label="USDC contract"><ValueId label="USDC contract" value={t.debtAsset} contract /></Field>
      <Field label="XLM contract"><ValueId label="XLM contract" value={t.collateralAsset} contract /></Field>
    </dl>
  </>;
}

export function ReceiptView({ result: r, example = false, back }: { result: Receipt; example?: boolean; back?: ReactNode }) {
  const saved = r.verificationSource === "saved_archive";
  const market = r.txHash === ice.hash ? "On Ice" :
    r.terms.guard === v2.guard ? "Blend V2 Legacy" :
    r.terms.guard === v21.guard ? (r.txHash === filmedReceiptHash ? v21.name : "Blend V2.1") : undefined;
  const path = "/receipt/" + r.txHash;
  const source = saved ? "?source=saved_archive" : "";
  return <CompactFigures><RecordPage compact title={example ? "Saved settlement example" : "Settlement receipt"}
    titleHelp={market && <Help label="Blend version" symbol="!">{market}</Help>} actions={back}>
    <DeskCard as="article" className={"sheet " + panel.card} data-verification-source={r.verificationSource}>
      <div className={panel.heading + " " + record.copyRow}>
        <span className="tag verified">{saved ? "Archive verified" : "Live RPC verified"}</span>
        <Copy value={path} label="Copy link" caption="Copy link" />
      </div>
      <Position payout={r.payout} receipt settled={r} />
      <SettlementTerms terms={r.terms} fee={r.networkFee} />
      <div className={panel.slot}>
        <a className="button primary wide" href={r.stellarExpertTxUrl} {...newTab}>
          Transaction on Stellar Expert
        </a>
      </div>
      <Accordion title="Transaction details">
        <div className={styles.details}>
          <Charges result={r} />
          <Balances result={r} />
          <Verification result={r} />
          <div className={styles.exports}>
            <a className="raw" href={r.horizonTxUrl} {...newTab}>Raw JSON</a>
            <Link prefetch={false} href="/proofs">Proofs</Link>
            <a href={"/api/receipts/" + r.txHash + source} download={"close-quote-" + r.txHash + ".json"}>Download JSON</a>
          </div>
          {example && <div className={styles.links}>
            <Link prefetch={false} href={path}>Check live record</Link>
          </div>}
        </div>
      </Accordion>
    </DeskCard>
  </RecordPage></CompactFigures>;
}
