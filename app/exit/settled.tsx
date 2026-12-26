"use client";

import { useState } from "react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { OwnerRequest, Settlement } from "../../lib/exit/types.ts";
import { Amount, CompactFigures } from "../figures";
import { SettlementCheck } from "../icons";
import { Term } from "../primitives";
import { shortId, ValueId } from "../value-id";
import { Offers } from "./offers";
import { DebtShares, ProtocolBadge } from "./shared";
import styles from "./exit.module.css";
import ui from "./offers.module.css";

// confirmedExit checks the residual debt and raw shares are both zero before
// returning this status. Neither value can be inferred while a send is pending.
const remainingDebt = "0", remainingShares = "0";

export function SettlementDetails({ request: r, children }: { request: OwnerRequest; children: ReactNode }) {
  const { networkFee: fee, spent, refund, txHash } = r.settlement!;
  return <>
    <div className="spread">
      <h3>Settlement details</h3>
      <ProtocolBadge name={r.name} />
    </div>
    <dl className={styles.rows} data-desk-metrics="">
      <div><dt>Winning dealer</dt><dd><ValueId value={r.selection!.terms.dealer} label="winning dealer" /></dd></div>
      <div><dt>Repayment</dt><dd><Amount raw={spent} asset="USDC" /></dd></div>
      <div><dt>Unused cap</dt><dd><Amount raw={refund} asset="USDC" /></dd></div>
    </dl>
    <div className={ui.fees}>
      <h4>Network fee</h4>
      <dl className={styles.rows + " " + ui.terms}>
        <div><dt>Gross</dt><dd><Amount raw={fee.debitStroops} asset="XLM" /></dd></div>
        <div><dt>Refund</dt><dd><Amount raw={fee.refundStroops} asset="XLM" /></dd></div>
        <div><dt>Net</dt><dd><Amount raw={fee.stroops} asset="XLM" /></dd></div>
      </dl>
    </div>
    <details className={styles.disclosure}>
      <summary>Transaction details</summary>
      <div className={styles.detailBody}>
        <dl className={styles.rows}>
          <div><dt>Transaction hash</dt><dd><ValueId label="transaction hash" value={txHash} /></dd></div>
          <div><dt>Request ID</dt><dd><ValueId label="request ID" value={r.id} /></dd></div>
          <DebtShares value={remainingShares} />
        </dl>
      </div>
    </details>
    <details className={styles.disclosure}>
      <summary>Before close</summary>
      <div className={styles.detailBody}>{children}</div>
    </details>
  </>;
}

function Observations({ settlement, winner }: { settlement: Settlement; winner: string }) {
  const { observations, balancesVerified } = settlement;
  return <details className={styles.disclosure}>
    <summary>Dealer balance observations</summary>
    <div className={styles.detailBody}>
      <p>Before at ledger {observations.beforeLedger}. {observations.afterLedger !== null && `After at ledger ${observations.afterLedger}. `}
        {observations.status === "unavailable" ? "Balance check unavailable." :
          observations.status === "mismatch" && "Later balances differ from the expected amounts."}</p>
      {observations.dealers.map(row => <div key={row.address} className={ui.observation}>
        <div className="spread">
          <ValueId value={row.address} label={"dealer " + shortId(row.address)} />
          {row.address === winner ? <span className={styles.status} data-ready="true">Selected</span> :
            balancesVerified && row.before && row.after && <span className={ui.unchanged}>Unchanged</span>}
        </div>
        <dl>
          {(["before", "after"] as const).map(phase => <div key={phase}>
            <dt>{phase === "before" ? "Before" : "After"}</dt>
            <dd>{row[phase] ? <>
              <Amount raw={row[phase].usdc} asset="USDC" />
              <Amount raw={row[phase].xlm} asset="XLM" />
            </> : "Unavailable"}</dd>
          </div>)}
        </dl>
      </div>)}
    </div>
  </details>;
}

export function Summary({ request: r, busy, create }: {
  request: OwnerRequest; busy: boolean; create: () => Promise<object>;
}) {
  const s = r.selection!, proof = r.settlement!;
  return <div className={ui.result}>
    <div className={styles.success} role="status"><SettlementCheck />Confirmed on Stellar Testnet
      <span>L{proof.ledger}</span>
    </div>
    <CompactFigures icons>
      <dl className={ui.totals} aria-label="Settlement summary">
        <div><dt>Remaining debt</dt><dd><Amount raw={remainingDebt} compact asset="USDC" /></dd></div>
        <div><dt><Term name="Remaining collateral" /></dt><dd><Amount raw={proof.retained} asset="XLM" /></dd></div>
        <div><dt>Dealer payout</dt><dd><Amount raw={proof.payout} asset="XLM" /></dd></div>
      </dl>
    </CompactFigures>
    <Link className="button primary wide" prefetch={false} href={"/receipt/" + proof.txHash}>View verified receipt</Link>
    <Observations settlement={proof} winner={s.terms.dealer} />
    <details className={styles.disclosure}>
      <summary>Private off-chain comparison</summary>
      <div className={styles.detailBody + " " + ui.privateComparison}>
        <p>Only the selected dealer participated. <span>The chain verifies the close. This desk ranks offers.</span></p>
        {s.comparison.offers.filter(o => o.hash).length > 1 &&
          <p>{proof.balancesVerified ? "Unselected dealer balances were unchanged." :
            "Other wallet activity could not be reconciled. Check the balance observations separately."}</p>}
        <Offers comparison={s.comparison} cap={s.terms.cap} busy={busy} winner={proof.quoteHash} />
      </div>
    </details>
    <ComparisonExport create={create} busy={busy} hash={proof.txHash} />
  </div>;
}

function ComparisonExport({ busy, create, hash }: { busy: boolean; create: () => Promise<object>; hash: string }) {
  const [artifact, setArtifact] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  async function prepare() {
    setChecking(true);
    setError("");
    try { setArtifact(JSON.stringify(await create(), null, 2)); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t verify evidence."); }
    finally { setChecking(false); }
  }
  return <details className={styles.disclosure}>
    <summary>Review comparison export</summary>
    <p>After recorded authorizations expire, review the public close and quotes without other dealers’ names. Nothing is published.</p>
    {!artifact ? <button className="text-button" disabled={busy || checking} onClick={prepare}>Prepare draft</button> :
      <>
        <pre className={styles.artifact}>{artifact}</pre>
        <a download={"comparison-" + hash + ".json"} href={"data:application/json," + encodeURIComponent(artifact)}>
          Download reviewed draft
        </a>
      </>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </details>;
}
