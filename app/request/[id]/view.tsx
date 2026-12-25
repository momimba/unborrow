"use client";

import { useEffect, useState } from "react";
import { useOpenDesk } from "../../navigation";
import { ConnectWallet, useConnection, useWallet, WalletNotice } from "../../wallet-ui";
import { recover } from "../../exit/recovery";
import { Pricing } from "./pricing";
import type { DealerRequest } from "../../../lib/exit/types.ts";
import { Amount } from "../../figures";
import DeskCard from "../../desk-raster";
import { DeskStage } from "../../desk-workspace";
import { ValueId } from "../../value-id";
import { Balances } from "../../exit/position";
import { DebtShares, fetchJson, MarketDetails, marketLabel, ProtocolBadge, requestStatus, ShareDetails, useElapsed, When } from "../../exit/shared";
import styles from "../../exit/exit.module.css";

export function DealerView({ id }: { id: string }) {
  const { who, issue, revision: grant } = useConnection();
  const [request, setRequest] = useState<DealerRequest>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [wasQuoting, setWasQuoting] = useState(false);
  const elapsed = useElapsed(request?.expiresAt);
  useEffect(() => {
    let active = true;
    fetchJson<DealerRequest>("/api/dealer/" + encodeURIComponent(id)).then(next => {
      if (next.id !== id) throw new Error("Request not found.");
      if (active) setRequest(next);
    }).catch(() => { if (active) setError("Request unavailable. Check the link or refresh."); });
    return () => { active = false; };
  }, [id, revision]);

  const status = request && requestStatus(request, elapsed);
  const quote = request && who && who !== request.borrower && status === "Open";
  const checking = !request && !error;
  const paired = quote || (checking && wasQuoting);
  return <article className={styles.dealer} data-quoting={paired || undefined}>
    <div className="spread">
      <h1>Exit request</h1>
      <button className="text-button" type="button" disabled={checking}
        onClick={() => {
          setWasQuoting(!!quote);
          setError("");
          setRequest(undefined);
          setRevision(value => value + 1);
        }}>Refresh status</button>
    </div>
    <DeskStage scene={checking ? "checking" : quote ? "pricing-" + grant : "invitation"}>
      <div className={styles.columns} data-checking={checking || undefined} data-paired={paired || undefined}>
        <DeskCard side={paired ? "start" : "single"}>
          <div className={styles.panel + " " + styles.position}>
            {!request ? <p role="status">{error || "Loading request"}</p> : <>
              <div className="spread">
                {paired ? <h2>Request summary</h2> : <ProtocolBadge name={request.name} />}
                <div className={styles.requestBadges}>
                  {paired && <ProtocolBadge name={request.name} />}
                  <span className={styles.status} data-ready={status === "Open"} role="status">{status}</span>
                </div>
              </div>
              <Balances p={request} estimated />
              <dl className={styles.rows} data-desk-metrics="">
                <div><dt>Repayment cap</dt><dd><Amount raw={request.repaymentCap} asset="USDC" /></dd></div>
                <div><dt>Expiry</dt><dd><When seconds={request.expiresAt} date /></dd></div>
                {paired && <RequestIdentifiers request={request} />}
              </dl>
              {!who && <div className={styles.connect}>
                {status !== "Open" && <p>This request is closed. Borrowers can connect to recover it.</p>}
                <ConnectWallet label={status === "Open" ? "Connect wallet to quote" : "Connect wallet to recover"} />
                {issue && <p role="alert" className={styles.error}>{issue.message}</p>}
              </div>}
              {who === request.borrower && <Restore id={id} key={grant} />}
              <RequestDetails request={request} showIdentifiers={!paired} />
            </>}
          </div>
        </DeskCard>
        {paired && <DeskCard side="end" bodyClassName={styles.panel}>
          {quote ? <Pricing key={request.id + grant + who} request={request} /> :
            <div className={styles.placeholder} aria-hidden="true" />}
        </DeskCard>}
      </div>
    </DeskStage>
  </article>;
}

function RequestIdentifiers({ request }: { request: DealerRequest }) {
  return <>
    <div><dt>Borrower</dt><dd><ValueId label="borrower address" value={request.borrower} /></dd></div>
    <div><dt>Request ID</dt><dd><ValueId label="request ID" value={request.id} /></dd></div>
  </>;
}

function RequestDetails({ request, showIdentifiers }: { request: DealerRequest; showIdentifiers: boolean }) {
  return <details className={styles.disclosure}>
    <summary>Request details</summary>
    <div className={styles.detailBody}>
      <dl className={styles.rows}>
        {showIdentifiers && <RequestIdentifiers request={request} />}
        <div><dt>Snapshot ledger</dt><dd>{request.ledger}</dd></div>
        <div><dt>As of</dt><dd><When seconds={request.asOf} date /></dd></div>
        <DebtShares value={request.debtShares} />
        <ShareDetails p={request} />
      </dl>
      <div className={styles.groupTitle}>Market</div>
      <dl className={styles.rows}>
        <div><dt>Protocol</dt><dd>{marketLabel(request.name)}</dd></div>
        <MarketDetails p={request} compact />
      </dl>
    </div>
  </details>;
}

function Restore({ id }: { id: string }) {
  const wallet = useWallet();
  const openDesk = useOpenDesk();
  return <>
    <button className="text-button" disabled={wallet.busy} onClick={() => wallet.run(async () => {
      if (await recover(wallet, id)) openDesk();
    })}>Recover request</button>
    <WalletNotice {...wallet} />
  </>;
}
