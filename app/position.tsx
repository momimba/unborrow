import type { ReactNode } from "react";
import { collateralAfter } from "../lib/collateral.ts";
import { LIFETIME, type Collateral, type NetworkFee, type Snapshot, type Terms } from "../lib/terms.ts";
import { Copy } from "./copy";
import { Amount, CompactFigures, Digits, Quantity } from "./figures";
import { DottedTooltip, Help, Term } from "./primitives";
import { Field } from "./record";
import styles from "./position.module.css";

type Raw = string | bigint;

type PositionProps = {
  payout: Raw;
  sample?: Snapshot;
  opening?: { collateral: Raw; debt: Raw };
  settled?: {
    collateral?: Collateral;
    residualDebt: string;
    residualShares: string;
  };
  inactive?: boolean;
  receipt?: boolean;
};

export function Position({ payout, sample, opening, settled, inactive, receipt }: PositionProps) {
  // Only an execution index can establish the final remainder. Never substitute
  // an opening deposit or a pre-sign estimate for a missing settlement value.
  const collateral = settled ? settled.collateral : !inactive && sample?.bRate ?
    collateralAfter(BigInt(sample.collateralShares), BigInt(sample.bRate), BigInt(payout)) : undefined;
  const showOpening = !settled && !collateral && !!opening;
  const remaining = showOpening ? opening.collateral : collateral?.remaining;
  const debt = sample?.debt ?? opening?.debt;
  return <CompactFigures icons><dl className={styles.position} aria-label={receipt ? "Settlement summary" : "Loan position"}>
    {settled && <div className={receipt ? "debt-row" : "debt-row " + styles.closed}>
      <dt>
        <span>Residual debt</span>
        {settled.residualShares !== "0" &&
          <span className={styles.shares}>Debt shares: <Digits value={settled.residualShares} /></span>}
      </dt>
      <dd><Amount asset="USDC" raw={settled.residualDebt} compact /></dd>
    </div>}
    <div className={styles.payout}>
      <dt>{settled ? "Paid to dealer" : inactive ? "Quoted payout" : "To dealer"}</dt>
      <dd><Amount raw={payout} asset="XLM" /></dd>
    </div>
    {!inactive && <div>
      <dt>{receipt ? <Term name="Remaining collateral" /> : settled ? "Remaining collateral" :
        showOpening ? "Opening collateral" :
          <DottedTooltip tip={remaining === undefined ?
            "The snapshot is missing the supply index needed to estimate the remaining collateral." :
            "Estimated collateral remaining in the lending pool after the dealer payout."}>
            Est. remaining collateral
          </DottedTooltip>}</dt>
      <dd>{remaining !== undefined ? <Amount asset="XLM" raw={remaining} compact /> : "Unavailable"}</dd>
    </div>}
    {!settled && !inactive && <div className="debt-row">
      <dt>{sample ? "Debt" : "Opening debt"}</dt>
      <dd>{debt !== undefined ? <Amount asset="USDC" raw={debt} compact /> : "Unavailable"}</dd>
    </div>}
  </dl></CompactFigures>;
}

export function ReviewTerms({ cap, expiry, debtShares, maxFee, inactive, feeLabel = "Borrower network fee limit" }: {
  cap: Raw; expiry?: number; debtShares?: string; maxFee?: string; inactive?: boolean; feeLabel?: string;
}) {
  return <dl className={styles.terms} aria-label="Quote terms">
    <Field label={<span className={styles.capLabel}>
      Dealer repayment cap
      <Help label="Dealer repayment cap" symbol="!">Dealer supplies the USDC up to this cap. Any unused USDC returns to the dealer.</Help>
    </span>}>
      <Amount raw={cap} asset="USDC" />
    </Field>
    {debtShares && <Field label="Debt shares (raw)"><Digits value={debtShares} /></Field>}
    <Field label={expiry ? "Quote expiry" : "Quote lifetime"}>
      {expiry ? <code>L{expiry}</code> : <Quantity value={LIFETIME} unit="ledgers" />}
    </Field>
    {!inactive && <Field label={maxFee ? feeLabel : "Borrower network fee"}>
      {maxFee ? <Amount raw={maxFee} asset="XLM" /> : "After simulation"}
    </Field>}
  </dl>;
}

export function FundingLine({ children, status }: { children: ReactNode; status?: string }) {
  return <div className={styles.funding}>
    {status && <span role="status">{status}</span>}
    {children}
  </div>;
}

// The signed bounds are historical once settled. Keep the gross debit
// distinct from the final network charge, even when both are available.
export function SettlementTerms({ terms, fee, children }: {
  terms: Pick<Terms, "cap" | "expiryLedger">; fee?: NetworkFee; children?: ReactNode;
}) {
  return <dl className={styles.terms} aria-label="Settlement terms">
    <Field label="Signed repayment cap"><Amount raw={terms.cap} asset="USDC" /></Field>
    {fee && <Field label="Initial fee debit"><Amount raw={fee.debitStroops} asset="XLM" /></Field>}
    <Field label="Signed through"><code>L{terms.expiryLedger}</code></Field>
    {children}
  </dl>;
}

export function SettledQuote({ result, terms }: {
  result: { txHash: string; debtSpent: string; fee: string; ledger: number; networkFee?: NetworkFee };
  terms: Terms;
}) {
  return <>
    <SettlementTerms terms={terms} fee={result.networkFee}>
      <Field label="Dealer repaid"><Amount raw={result.debtSpent} asset="USDC" compact /></Field>
      <Field label={<Term name="Network fee" />}><Amount raw={result.fee} asset="XLM" compact /></Field>
      <Field label="Settlement ledger"><code>L{result.ledger}</code></Field>
    </SettlementTerms>
    <div className={styles.funding}>
      <Copy value={"/receipt/" + result.txHash} label="Copy receipt link" caption="Copy receipt link" />
    </div>
  </>;
}
