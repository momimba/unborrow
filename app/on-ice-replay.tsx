"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import proof from "../evidence/on-ice-rehearsal.json";
import { CompactFigures, Quantity } from "./figures";
import { SettlementCheck } from "./icons";
import { newTab } from "./links";
import { Field } from "./record";
import { useReplayMotion } from "./use-visible-motion";
import styles from "./how-it-works.module.css";

const { start, simulations, close, settlement, testnet } = proof;
const { flashLoan, withdrawCollateral } = simulations;

// The pool status and collateral requirement are distinct simulation failures.
// Only the confirmed, dealer-funded close changes the displayed balances.
if (flashLoan.onIce.result !== "InvalidPoolStatus" ||
    withdrawCollateral.active.result !== "InvalidHf" || withdrawCollateral.onIce.result !== "InvalidHf" ||
    close.onIce !== "Settled" || close.ledger !== testnet.transactions.close.ledger ||
    settlement.residualUSDC !== "0.0000000" || settlement.debtShares !== "0") {
  throw new Error("On Ice evidence does not match the recorded example");
}

function Lock() {
  return <svg className={styles.lock} width="18" height="18" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M6 9V6a4 4 0 0 1 8 0v3" />
    <rect x="3.5" y="9" width="13" height="9" rx="2.2" />
    <path d="M10 12.5v2" />
  </svg>;
}

export default function OnIceReplay({ inline = false }: { inline?: boolean }) {
  const [stage, setStage] = useState<"opening" | "blocked" | "closed">("opening");
  const surface = useReplayMotion(stage);
  const sandbox = useRef<HTMLAnchorElement>(null);
  const closed = stage === "closed";
  useLayoutEffect(() => {
    if (closed) sandbox.current?.focus({ preventScroll: true });
  }, [closed]);

  const action = closed && !inline ?
    <Link ref={sandbox} href="/sandbox" prefetch={false} className="button primary wide">Try live Sandbox</Link> :
    <button type="button" className={inline ? "button secondary wide" : "button primary wide"}
      onClick={() => setStage(closed ? "opening" : stage === "opening" ? "blocked" : "closed")}>
      {closed ? "Reset replay" : stage === "opening" ? "Replay withdrawal" : "Replay close"}
    </button>;
  return <CompactFigures icons>
    <section ref={surface} aria-label="Recorded On Ice position" data-stage={stage}
      className={styles.ice + (inline ? " " + styles.inline : "")}>
      {!inline && <div className={styles.frost} aria-hidden="true">
        {closed && <svg className={styles.wave} width="100%" height="100%" fill="none">
          <rect width="100%" height="100%" rx="14" pathLength="1" />
          <rect width="100%" height="100%" rx="14" pathLength="1" />
        </svg>}
      </div>}
      <div className={styles.heading}>
        <h3><Lock />On Ice pool</h3>
      </div>
      <div aria-live="polite" aria-atomic="true" className={closed && !inline ? styles.settled : undefined}>
        <dl aria-label="Loan position" className={closed && inline ? styles.settled : undefined}>
          {closed ? <>
            <Field label="Dealer repays pool"><Quantity value={settlement.spentUSDC} unit="USDC" /></Field>
            <Field label="Dealer receives"><Quantity value={settlement.dealerPayoutXLM} unit="XLM" /></Field>
            <div className={styles.closed}>
              <dt>Residual debt</dt>
              <dd><Quantity value={settlement.residualUSDC} unit="USDC" compact /></dd>
            </div>
            <Field label="Remaining collateral"><Quantity value={settlement.leftInBlendXLM} unit="XLM" /></Field>
          </> : <>
            <Field label="Collateral"><Quantity value={start.collateralXLM} unit="XLM" compact /></Field>
            <Field label="Debt"><Quantity value={start.debtUSDC} unit="USDC" /></Field>
            <Field label="Borrower wallet"><Quantity value={settlement.borrowerWalletBeforeUSDC} unit="USDC" compact /></Field>
          </>}
        </dl>
        {inline && action}
        <div className={styles.status}>
          {closed ? <>
            <strong className={styles.confirmed}><SettlementCheck className={styles.check} />{inline ? `Confirmed at L${close.ledger}` : "Loan closed"}</strong>
            {!inline && <a href={testnet.transactions.close.expert} {...newTab}>Settlement transaction</a>}
          </> : stage === "blocked" ? <>
            <strong>Withdrawal blocked</strong>
            <span>Collateral requirement (simulation)</span>
          </> : "Pool flash loan blocked in simulation"}
        </div>
      </div>
    </section>
    {!inline && action}
  </CompactFigures>;
}
