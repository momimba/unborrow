"use client";

import { useState } from "react";
import { amount } from "../../lib/terms.ts";
import { collateralAfter } from "../../lib/collateral.ts";
import { fitsFee, MAX_GROSS_FEE, minimumGrossFee, parseAmount, repaymentWindow, validateLimits } from "../../lib/exit/limits.ts";
import type { Limits, Position } from "../../lib/exit/types.ts";
import { Coin } from "../icons";
import { Help, Term } from "../primitives";
import { StatusText } from "../wallet-ui";
import { now, useElapsed } from "./shared";
import { Expiry } from "./expiry";
import styles from "./exit.module.css";

type Values = { payout: string; cap: string; fee: string; minutes: number };
export const emptyForm: Values = { payout: "", cap: "", fee: "", minutes: 10 };

function parsed(input: string) {
  try { return { raw: input ? parseAmount(input) : undefined, error: "" }; }
  catch (e) { return { raw: undefined, error: (e as Error).message.replace(/\.$/, "") }; }
}

// The displayed debt uses the same upward rounding and seven-decimal units
// as Blend's oracle illustration. This reference never enters the limits.
function oracleDebt(p: Position) {
  const xlm = BigInt(p.xlmPrice);
  return amount((BigInt(p.debt) * BigInt(p.usdcPrice) + xlm - 1n) / xlm);
}

function checkLimits(position: Position, limits: Limits) {
  try { validateLimits(position, limits, now()); return ""; }
  catch (e) { return (e as Error).message.replace(/\.$/, ""); }
}

export function LimitForm({ position, values, update, busy, stale, status, error, submit }: {
  position: Position; values: Values; update: (next: Values) => void; busy: boolean;
  stale: boolean; status: string; error?: string; submit: (limits: Limits) => void;
}) {
  const { payout, cap, fee, minutes } = values;
  const expiresAt = position.asOf + minutes * 60;
  const expired = useElapsed(expiresAt);
  const { minimum } = repaymentWindow(position, expiresAt);
  const { raw: maxPayout, error: payoutError } = parsed(payout);
  const { raw: repaymentCap, error: capError } = parsed(cap);
  const { raw: maxFee, error: feeError } = parsed(fee);
  const limits = maxPayout && repaymentCap && maxFee ? { maxPayout, repaymentCap, maxFee, expiresAt } : null;
  const errors = {
    payout: payoutError || (maxPayout && BigInt(maxPayout) > BigInt(position.payoutRoom) ?
      "Payout exceeds available collateral or pool liquidity" : ""),
    cap: capError || (repaymentCap && BigInt(repaymentCap) < minimum ?
      "Repayment cap is below the buffered minimum" : ""),
    fee: feeError || (maxFee && !fitsFee(position, BigInt(maxFee)) ?
      BigInt(maxFee) > BigInt(position.walletXlm) ? "Fee limit exceeds spendable XLM" :
        BigInt(maxFee) > MAX_GROSS_FEE ? "Fee limit exceeds " + amount(MAX_GROSS_FEE) + " XLM" :
          "Fee limit must be at least " + amount(minimumGrossFee(position.baseFee)) + " XLM" : ""),
  };
  const retained = maxPayout && !errors.payout ?
    collateralAfter(BigInt(position.collateralShares), BigInt(position.bRate), BigInt(maxPayout)).remaining : null;
  const [problem, setProblem] = useState<{ position: Position; message: string }>();
  const invalid = errors.payout || errors.cap || errors.fee;
  const issue = expired ? "Snapshot expired. Refresh position to review limits" :
    stale ? "Position is stale. Refresh position to review limits" :
    invalid || (limits && checkLimits(position, limits)) || (problem?.position === position && problem.message);
  const ready = !!limits && !issue && !busy;
  const confirming = busy && status === "Sign request";
  const action = confirming ? "Confirm in wallet" : busy ? status || "Checking position" :
    expired ? "Snapshot expired" : stale ? "Position is stale" :
    !payout ? "Enter payout limit" : payoutError ? "Invalid payout limit" : errors.payout ? "Payout too high" :
    !cap ? "Enter repayment cap" : capError ? "Invalid repayment cap" : errors.cap ? "Cap too low" :
    !fee ? "Enter fee limit" : feeError ? "Invalid fee limit" :
    errors.fee && maxFee ? (BigInt(maxFee) < minimumGrossFee(position.baseFee) ? "Fee too low" : "Fee too high") :
    issue ? "Check expiry" : "Request quotes";
  function change(partial: Partial<Values>) {
    setProblem(undefined);
    update({ ...values, ...partial });
  }
  function field(key: "payout" | "cap" | "fee", label: string, placeholder: string, asset: "XLM" | "USDC") {
    const message = errors[key];
    return <>
      <label htmlFor={"exit-" + key}>{label}</label>
      <div className={styles.entry}>
        <input id={"exit-" + key} value={values[key]} type="text" inputMode="decimal" autoComplete="off" required
          placeholder={placeholder} spellCheck={false} aria-invalid={!!message}
          aria-describedby={"hint-" + key + (message ? " error-" + key : "")} disabled={busy}
          onChange={event => change({ [key]: event.target.value })} />
        <span><Coin asset={asset} />{asset}</span>
      </div>
      {message && <span id={"error-" + key} hidden>{message}</span>}
    </>;
  }
  return <form className={styles.limits} aria-label="Close your loan" noValidate onSubmit={event => {
    event.preventDefault();
    if (!ready || !limits) return;
    // The clock may have advanced since the last paint.
    const message = checkLimits(position, limits);
    if (message) { setProblem({ position, message }); return; }
    submit(limits);
  }}>
    <div className={styles.title}>
      <h3>Close your loan</h3>
      <Help label="Who can see your limits">
        Dealers see the repayment cap. Payout and fee limits stay private. Fees vary by offer.
      </Help>
    </div>
    <div>
      {field("payout", "Maximum collateral payout", "Enter payout limit", "XLM")}
      <div id="hint-payout">
        <div className={styles.anchors}>
          <div>Debt at oracle price <strong>{oracleDebt(position)} XLM</strong></div>
          <div>Available collateral <strong>{amount(position.payoutRoom)} XLM</strong></div>
        </div>
        <div className={styles.retained}>
          <Term name="Est. remaining collateral" />
          <strong aria-live="polite">{retained === null ? "Pending limit" : amount(retained) + " XLM"}</strong>
        </div>
      </div>
    </div>
    <div>
      {field("cap", "Repayment cap", "Enter repayment cap", "USDC")}
      <div id="hint-cap">
        <div className={styles.hint}>
          <span>Min. with interest buffer</span>
          <button type="button" className="text-button" disabled={busy || stale} onClick={() => change({ cap: amount(minimum) })}
            aria-label={"Use minimum cap " + amount(minimum) + " USDC"}>{amount(minimum)} USDC</button>
        </div>
      </div>
    </div>
    <div>
      {field("fee", "Maximum gross network fee", "Enter fee limit", "XLM")}
      <div id="hint-fee">
        <div className={styles.hint}>Spendable XLM <strong>{amount(position.walletXlm)} XLM</strong></div>
      </div>
    </div>
    <Expiry minutes={minutes} asOf={position.asOf} disabled={busy} change={minutes => change({ minutes })} />
    <div>
      <button className="button primary wide" type="submit" disabled={!ready} aria-busy={busy}
        aria-describedby="exit-status">
        <span key={action} className={styles.actionLabel} data-confirming={confirming || undefined}>{action}</span>
      </button>
      <div className={issue ? styles.validation : styles.feedback} id="exit-status">
        {!busy && (issue ? <p role="alert">{issue}</p> :
          error && <p role="alert" className={styles.error}><StatusText message={error} /></p>)}
      </div>
    </div>
  </form>;
}
