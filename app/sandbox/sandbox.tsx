"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { CAP, PAYOUT, PRINCIPAL, SANDBOX_DEPOSIT } from "../../lib/terms.ts";
import { demo as example } from "./demo";
import { Amount, CompactFigures } from "../figures";
import DeskCard from "../desk-raster";
import { newTab, SettlementLink } from "../links";
import { FundingLine, Position, ReviewTerms, SettlementTerms } from "../position";
import panel from "../position.module.css";
import { DottedTooltip } from "../primitives";
import { Field, RecordPage } from "../record";
import { TechnicalDetails } from "./observations";
import { Offers } from "./offers";
import { observations, useReceiptLookup, useRunHistory, type Display } from "./restoration";
import type { Choice, Progress, Review } from "./settlement";
import { useSettlement } from "./use-settlement";
import styles from "./sandbox.module.css";

const stages = ["Funding accounts", "Opening loan", "Checking withdrawal", "Settling on-chain", "Verifying receipt"];

function Examples({ finished, inProgress, hasHash }: { finished: boolean; inProgress: boolean; hasHash: boolean }) {
  return <div className={styles.examples}>
    {finished && <a href="/sandbox">Start new run</a>}
    {!hasHash && <Link prefetch={false}
        href={"/receipt/" + example.txHash + "?source=saved_archive&from=sandbox"} {...newTab}>
        Saved receipt
      </Link>}
    <Link prefetch={false} href="/proofs/on-ice"
      target={inProgress ? "_blank" : undefined} rel="noopener noreferrer"
      aria-description={inProgress ? "Opens in a new tab" : undefined}>
      On Ice proof
    </Link>
  </div>;
}

function Tracker({ data }: { data: Display }) {
  const { step } = data;
  const phase = data.result ? 4 : data.hash || step === "signing" ? 3 :
    step === "fund" || step === "trust" ? 0 : step === "loan" ? 1 : 2;
  const label = step === "trust" ? "Setting up trustlines" : step === "selecting" ? "Checking selected offer" :
    step === "sign" && data.quote ? "Authorizing quote" :
    step === "wait" ? "Waiting for accrual" : step === "close" ? "Preparing quote" :
    step === "signing" ? "Signing settlement" : step === "checking" ? "Checking transaction" :
    step === "verify" ? "Verifying balances" : stages[phase];
  return <div className={styles.tracker}>
    <ol className={styles.track} role="list" aria-label="Settlement steps">
      {stages.map((title, i) => <li key={title} aria-label={i === phase ? label : title}
        data-complete={i < phase} aria-current={i === phase ? "step" : undefined} />)}
    </ol>
    <span role="status" aria-live="polite">{label}</span>
  </div>;
}

function Frame({ children, actions, description }: { children: ReactNode; actions: ReactNode; description?: ReactNode }) {
  return <CompactFigures><RecordPage compact title="Sandbox" description={description}
    actions={actions}>{children}</RecordPage></CompactFigures>;
}

function Restore({ hash }: { hash: string }) {
  const { lookup, retry } = useReceiptLookup(hash);
  if (lookup.step === "restored") return <Card data={lookup} />;
  const { step } = lookup;
  const title = {
    invalid: "Invalid transaction hash", checking: "Checking transaction",
    delayed: "Receipt lookup delayed", unavailable: "Receipt unavailable",
  }[step];
  return <Frame actions={<Link href="/proofs/on-ice">On Ice proof</Link>}>
    <DeskCard as="section" className={"sheet " + panel.card} data-step={step}>
      <div className={panel.heading}>
        <h2 role="status">{title}</h2>
        {step !== "invalid" && <SettlementLink hash={hash} />}
      </div>
      {step !== "checking" && <div className={panel.slot}>
        {step === "invalid" ? <a href="/sandbox" className="button primary wide">Back to Sandbox</a> :
          <button type="button" className="button primary wide" onClick={retry}>Re-check status</button>}
      </div>}
    </DeskCard>
  </Frame>;
}

function description(data: Display, preview?: boolean) {
  if (data.step === "failed") {
    if (data.reason === "quota") return <span role="alert">Daily Testnet funding limit reached. Try after 00:00 UTC.</span>;
    if (data.reason === "limited") return <span role="alert">Too many starts. Try again in 15 minutes.</span>;
    if (data.reason === "capacity") return <span role="alert">Sandbox temporarily unavailable. Try again later.</span>;
    if (data.reason === "recovery") return <span role="alert">Settlement status unknown. Check this run again.</span>;
    const issue = data.reason && { cap: "Repayment cap exceeded", cancelled: "Quote cancelled", expired: "Quote expired",
      changed: "Terms or position changed", funds: "Insufficient dealer funds", unavailable: "Offer unavailable",
      fee: "Fee limit exceeded" }[data.reason];
    return <span role="alert" className="notice error">
      {issue ? issue + ". New quote required" : data.loan ? "Settlement interrupted" : "Account setup stopped"}
    </span>;
  }
  if (data.step === "unavailable") return <span role="status">Receipt unavailable</span>;
  if (preview) return "Read-only fixture";
  if (data.step === "done" || data.step === "restored") return;
  if ("comparison" in data) {
    if (data.comparison.offers.some(o => o.issue === "fee") && !data.selected)
      return <span role="alert">Fee increased. Review and confirm again.</span>;
    if (data.comparison.offers.every(o => o.issue)) return "Quotes unavailable";
    if (data.selected) return data.selected === data.comparison.offers[0].id ? "Review Dealer A" : "Review Dealer B";
    return "Choose a dealer";
  }
}

type CardProps = {
  data: Display;
  run?: ReturnType<typeof useSettlement>;
  demo?: { ready: boolean; start: () => void; comparison: Review["comparison"] };
  preview?: boolean;
  previewChoice?: (choice: Choice) => void;
};

function Action({ data, run, preview, demo }: CardProps) {
  const { step } = data;
  if (step === "done" || step === "restored") return <Link prefetch={false} className="button primary wide"
    href={"/receipt/" + data.hash + (preview ? "?source=saved_archive&from=preview" : "?from=sandbox")}>Receipt</Link>;
  if (step === "tx-failed" || step === "rejected") return <a href="/sandbox" className="button primary wide">Start new run</a>;
  if (step === "failed" && data.reason && ["quota", "limited", "capacity", "recovery"].includes(data.reason))
    return <button className="button primary wide" type="button" disabled={!run?.ready} onClick={run?.start}>
      {data.reason === "recovery" ? "Re-check status" : "Check availability"}
    </button>;
  if (run?.running || (preview && step !== "review" && step !== "pending")) return <Tracker data={data} />;
  if (step === "review") {
    const { selected, comparison } = data;
    const refresh = comparison.offers.every(o => o.issue);
    const active = comparison.offers.find(o => o.id === selected);
    const approvedFee = active && !active.issue && active.maxFee;
    return <button className={"button primary wide " + styles.confirm} type="button"
      disabled={!run?.ready || (!refresh && !approvedFee)}
      onClick={() => refresh ? run?.choose("refresh") : selected && approvedFee &&
        run?.choose({ confirm: selected, approvedFee })}>
      {refresh ? "Request new quotes" : "Confirm settlement"}
    </button>;
  }
  return <button className="button primary wide" type="button" disabled={!(demo ?? run)?.ready}
    onClick={demo?.start ?? run?.start}>
    {step === "ready" ? "Get quotes" : step === "failed" ? "Start a fresh run" : "Re-check status"}
  </button>;
}

const demoDescription = "Interactive demo. No transactions are sent.";

function Card(props: CardProps) {
  const { data, run, preview } = props;
  const { result, step, hash } = data;
  const { quote } = observations(data);
  const terms = result?.terms ?? quote?.terms;
  const verified = step === "done" || step === "restored";
  // Keep the transaction and its recheck action stationary when the RPC times out.
  const status = step === "pending" ? "Status unknown" : step === "tx-failed" ? "Settlement failed" :
    step === "rejected" ? "Transaction rejected" : undefined;
  // A decoded close can outlive a failed public receipt lookup. Never enable
  // the receipt action until the separate verification finishes.
  const closed = result && (verified || step === "unavailable") ? result : undefined;
  const observed = quote?.before ?? quote?.signedAt ?? quote?.atDraft;
  const sample = observed && step === "close" && data.accruedDebt ? { ...observed, debt: data.accruedDebt } : observed;
  const opening = props.demo ? example.opening : { collateral: quote?.sandbox?.before.metrics.totalCollateralXlm ?? SANDBOX_DEPOSIT,
    debt: quote?.sandbox?.before.accruedDebt ?? PRINCIPAL };
  return <Frame description={props.demo ? demoDescription : description(data, preview)}
    actions={<Examples finished={verified} hasHash={!!hash}
      inProgress={!!run?.running || step === "review" || step === "pending" || step === "unavailable"} />}>
    <DeskCard as="section" className={"sheet " + panel.card} aria-label="Settlement" data-step={step}>
      {"comparison" in data ? <Offers data={data} choose={run?.choose ?? props.previewChoice} /> :
        <>
          <Position payout={closed?.payout ?? terms?.payout ?? props.demo?.comparison.offers[1].payout ?? PAYOUT}
            opening={opening} sample={sample} settled={closed} />
          {closed ? <SettlementTerms terms={closed.terms} fee={closed.networkFee} /> : <>
            <ReviewTerms cap={terms?.cap ?? props.demo?.comparison.cap ?? CAP} expiry={terms?.expiryLedger} inactive={!!props.demo}
              maxFee={"maxFee" in data ? data.maxFee : undefined} feeLabel="Maximum fee debit" />
            {hash ? <FundingLine status={status}><SettlementLink hash={hash} /></FundingLine> :
              <div className={panel.funding}>
                <span><DottedTooltip tip="Example terms">Two demo dealers</DottedTooltip></span>
              </div>}
          </>}
        </>}
      {step === "unavailable" && <SettlementLink hash={hash} />}
      <div className={panel.slot}><Action {...props} /></div>
      <TechnicalDetails key={verified ? "settled" : "review"} data={data} closed={!!closed} demo={!!props.demo} />
    </DeskCard>
  </Frame>;
}

// Local choices never enter the settlement worker, mutate history or produce a receipt.
export function DemoSandbox({ comparison }: { comparison: Review["comparison"] }) {
  const [ready, setReady] = useState(false);
  const [review, setReview] = useState(false);
  const [selected, select] = useState<string>();
  useEffect(() => setReady(true), []);
  if (!review) return <Card data={{ step: "ready" }} demo={{ ready, comparison, start: () => setReview(true) }} />;
  const offer = comparison.offers.find(o => o.id === selected);
  const dealer = offer === comparison.offers[0] ? "Dealer A" : "Dealer B";
  const difference = BigInt(comparison.offers[0].payout) - BigInt(comparison.offers[1].payout);
  return <Frame description={demoDescription} actions={<div className={styles.examples}>
    <button className="text-button" type="button" onClick={() => { select(undefined); setReview(false); }}>
      Start over
    </button>
    <Link prefetch={false} href="/proofs/on-ice">On Ice proof</Link>
  </div>}>
    <DeskCard as="section" className={"sheet " + panel.card} aria-label="Settlement" data-step="review">
      <Offers demo data={{ comparison, selected, step: "review" }} choose={choice => {
        if (typeof choice === "object" && "select" in choice) select(choice.select);
      }} />
      <div className={styles.outcome} aria-live="polite" aria-atomic="true">
        {offer && !offer.issue ? <dl aria-label="Demo result" className={panel.terms}>
          <Field label={dealer + " would receive"}><Amount raw={offer.payout} asset="XLM" /></Field>
          <Field label="Debt after repayment"><Amount raw="0" asset="USDC" compact /></Field>
          <Field label="You’d keep in Blend"><Amount raw={offer.remaining} asset="XLM" /></Field>
        </dl> : <p>Dealer B asks for <Amount raw={difference} asset="XLM" compact /> less to repay the same debt.
          Select an offer to see what you’d keep in Blend.</p>}
      </div>
      <div className={panel.slot}>
        {offer ? <Link prefetch={false} className="button primary wide" href="/proofs">View verified proofs</Link> :
          <button type="button" disabled className={"button primary wide " + styles.confirm}>Choose a dealer</button>}
      </div>
    </DeskCard>
  </Frame>;
}

// A local selection only changes the highlighted offer and the details shown.
// The preview has no settlement runner, so confirmation stays disabled.
function PreviewComparison({ data }: { data: Review }) {
  const [selected, select] = useState<string>();
  return <Card data={{ ...data, selected }} preview previewChoice={choice => {
    if (typeof choice === "object" && "select" in choice) select(choice.select);
  }} />;
}

export function Sandbox({ preview, warm }: { preview?: Progress; warm?: boolean }) {
  const params = useSearchParams();
  const run = useSettlement(warm);
  useRunHistory(run.data);
  const hashes = params.getAll("tx");
  if (hashes.length && !(hashes.length === 1 && run.data.hash === hashes[0])) {
    const hash = hashes.length === 1 ? hashes[0] : "";
    return <Restore key={hash} hash={hash} />;
  }
  if (preview?.step === "review") return <PreviewComparison data={preview} />;
  if (preview) return <Card data={preview} preview />;
  return <Card data={run.data} run={run} />;
}
