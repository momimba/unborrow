import { amount } from "../../lib/terms.ts";
import type { Inspection, Position } from "../../lib/exit/types.ts";
import { Copy } from "../copy";
import { Amount, CompactFigures, Digits } from "../figures";
import { DeskIcon } from "../desk-workspace";
import { Coin } from "../icons";
import { Help } from "../primitives";
import { Picker } from "./expiry";
import { DebtShares, MarketDetails, marketLabel, ProtocolBadge, ShareDetails, When } from "./shared";
import styles from "./exit.module.css";

export function Intro({ dealer = false }: { dealer?: boolean }) {
  return <>
    <h3>{dealer ? "Dealer invitations" : "Close your loan"}</h3>
    <p>{dealer ? "Open an exit request to make an offer." :
      "Set limits, invite dealers and compare offers."}</p>
    <dl className={styles.marketPair}>
      <div><dt>Debt</dt><dd><Coin asset="USDC" />USDC</dd></div>
      <div><dt>Collateral</dt><dd><Coin asset="XLM" />XLM</dd></div>
    </dl>
  </>;
}

export function Balances({ p, estimated }: { p: Pick<Position, "debt" | "collateral">; estimated?: boolean }) {
  return <CompactFigures icons>
    <dl className={styles.balances} data-primary="" aria-label="Position snapshot">
      <div><dt>{estimated ? "Est. debt" : "Debt"} (USDC)</dt><dd><Amount raw={p.debt} asset="USDC" compact /></dd></div>
      <div><dt>Collateral (XLM)</dt><dd><Amount raw={p.collateral} asset="XLM" compact /></dd></div>
    </dl>
  </CompactFigures>;
}

function Details({ p, withdrawal }: { p: Position; withdrawal?: Inspection["withdrawal"] }) {
  return <details className={styles.disclosure}>
    <summary>Position details</summary>
    <div className={styles.detailBody}>
      <div className={styles.groupTitle}>Snapshot
        <Help label="About position estimates">
          Interest can change until settlement. Withdrawal size uses the oracle value of the shortfall. No swap was quoted.
        </Help>
      </div>
      <dl className={styles.rows}>
        <div><dt>Ledger</dt><dd>{p.ledger}</dd></div>
        <div><dt>Snapshot time</dt><dd><When seconds={p.asOf} date /></dd></div>
        <div><dt>Debt</dt><dd><Amount raw={p.debt} asset="USDC" /></dd></div>
        <div><dt>Collateral</dt><dd><Amount raw={p.collateral} asset="XLM" /></dd></div>
        <div><dt>Spendable XLM</dt><dd><Amount raw={p.walletXlm} asset="XLM" /></dd></div>
        {withdrawal && <div>
          <dt>Withdraw <Amount raw={withdrawal.amount} asset="XLM" /></dt>
          <dd>{withdrawal.result === "passed" ? "Simulation passed" :
            withdrawal.result === "blocked" ? "Simulation blocked" : "Estimate only"}</dd>
        </div>}
      </dl>
      <div className={styles.groupTitle}>Pool and reserves</div>
      <dl className={styles.rows}>
        <div><dt>Protocol</dt><dd>{marketLabel(p.name)}</dd></div>
        <div><dt>Pool status</dt><dd>{p.poolStatus === 0 ? "Active (0)" : p.poolStatus === 1 ? "Backstop Active (1)" : p.poolStatus}</dd></div>
        <DebtShares value={p.debtShares} />
        <ShareDetails p={p} />
        <div><dt>Collateral factor</dt><dd>{amount(p.cFactor)}</dd></div>
        <div><dt>Liability factor</dt><dd>{amount(p.lFactor)}</dd></div>
      </dl>
      <div className={styles.groupTitle}>Oracle prices</div>
      <dl className={styles.rows}>
        <div><dt>XLM oracle price</dt><dd>{amount(p.xlmPrice)}</dd></div>
        <div><dt>USDC oracle price</dt><dd>{amount(p.usdcPrice)}</dd></div>
        <div><dt>Oldest price</dt><dd><When seconds={p.priceTime} date /></dd></div>
      </dl>
      <div className={styles.groupTitle}>Contracts and addresses</div>
      <dl className={styles.contracts}><MarketDetails p={p} copy /></dl>
    </div>
  </details>;
}

function Loan({ p, withdrawal, dealerFunded }: {
  p: Position; withdrawal?: Inspection["withdrawal"]; dealerFunded: boolean;
}) {
  const covers = p.walletUsdc !== null && BigInt(p.walletUsdc) >= BigInt(p.debt);
  const blocked = withdrawal?.result === "blocked";
  return <>
    <Balances p={p} />
    <dl data-desk-metrics="" className={styles.rows}>
      <div><dt>Health factor</dt><dd><Digits value={amount(p.healthFactor)} /></dd></div>
      <div><dt>Withdrawable now</dt><dd>{p.headroom === null ? "Unavailable" :
        <Amount raw={p.headroom} asset="XLM" compact />}</dd></div>
      <div><dt>Spendable USDC</dt><dd>{p.walletUsdc === null ? "No authorized line" :
        <Amount raw={p.walletUsdc} asset="USDC" compact />}</dd></div>
    </dl>
    <div className={styles.coverage} data-covered={dealerFunded ? "dealer" : covers}>
      {!dealerFunded && !covers && <DeskIcon name="warning" />}
      {dealerFunded ? "Dealer funds repayment" : p.walletUsdc === null ? "Self-repayment unavailable" :
        covers ? "Wallet covers estimate" :
        blocked ? "Direct withdrawal blocked" : "Insufficient USDC balance"}
    </div>
    <Details p={p} withdrawal={withdrawal} />
  </>;
}

export function Observation({ view, loans, choosePool, refresh, busy, inspect, inspected, stale }: {
  loans: Inspection[]; choosePool: (guard: string) => void;
  view: Inspection; refresh: () => void; busy: boolean; inspect?: () => void; inspected: boolean; stale: boolean;
}) {
  const positions = loans.flatMap(loan => loan.position ? [loan.position] : []);
  return <>
    <div className="spread">
      <h3>{inspected ? "Public position" : "Your position"}</h3>
      {inspect && <button type="button" className={styles.utility} disabled={busy} onClick={inspect}>
        <DeskIcon name="inspect" />Inspect another address
      </button>}
    </div>
    <div className={styles.market}>
      {view.position && (positions.length > 1 ?
        <Picker compact label="Blend pool" disabled={busy}
          options={positions.map(p => marketLabel(p.name))}
          selected={positions.findIndex(p => p.guard === view.position?.guard)} change={i => choosePool(positions[i].guard)} /> :
        <ProtocolBadge name={view.position.name} />)}
      {inspected && <span className={styles.shortAddress}>
        <code>{view.borrower.slice(0, 4)}…{view.borrower.slice(-4)}</code>
        <Copy label="Copy inspected address" value={view.borrower} variant="icon" />
      </span>}
      <button type="button" className={styles.utility} disabled={busy} onClick={refresh}>
        <DeskIcon name="refresh" />Refresh position
      </button>
    </div>
    {stale && <div className={styles.stale}><DeskIcon name="clock" />Position snapshot is stale</div>}
    {view.position ? <Loan p={view.position} withdrawal={view.withdrawal}
      dealerFunded={view.state === "eligible" && view.position.walletUsdc === "0"} /> :
      view.poolStatus !== undefined && <p>Pool status {view.poolStatus === 0 ? "active (0)" : view.poolStatus}</p>}
  </>;
}
