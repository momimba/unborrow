import Link from "next/link";
import proof from "../../../evidence/on-ice-rehearsal.json";
import { Copy } from "../../copy";
import DeskCard from "../../desk-raster";
import { CompactFigures, Digits, Quantity } from "../../figures";
import { Identifier, newTab } from "../../links";
import OnIceReplay from "../../on-ice-replay";
import { Field, rawShares } from "../../record";
import record from "../../record.module.css";
import { onIceExample } from "./example";
import { pack } from "./pack";
import styles from "./on-ice.module.css";

export const metadata = {
  title: "On Ice pool exit",
  description: "A dealer-funded Blend V2 close on an isolated Stellar Testnet pool. Compare the simulations with the finalized settlement.",
};

const { testnet, simulations, close, settlement, provenance, mainnet } = proof;
const { transactions } = testnet;
const { flashLoan, borrow, withdrawCollateral } = simulations;

function Rejection({ result, code }: { result: string; code: number }) {
  return <code>{result} #{code}</code>;
}

function Result() {
  return <DeskCard as="section" side="start" className="sheet" bodyClassName={styles.outcome} aria-label="Rehearsal result">
    <h2>Settlement result</h2>
    <dl className={styles.result}>
      <div>
        <dt>Pool flash loan blocked</dt>
        <dd><code>#{flashLoan.onIce.code}</code></dd>
        <dd>Simulated</dd>
      </div>
      <div>
        <dt>Dealer-funded close</dt>
        <dd><code>L{close.ledger}</code></dd>
        <dd>Confirmed</dd>
      </div>
      <div>
        <dt>Residual debt</dt>
        <dd><Quantity value={settlement.residualUSDC} unit="USDC" compact /></dd>
      </div>
    </dl>
    <a className="button primary wide" href={transactions.close.expert} {...newTab}>
      Settlement transaction
    </a>
    <p className={styles.scope}>Test pool only. External liquidity wasn’t tested.</p>
  </DeskCard>;
}

function Comparison() {
  return <section aria-labelledby="comparison">
    <div className={record.section}>
      <h2 id="comparison">Active and On Ice</h2>
      <p>Same position and calls. Only pool status changed from <strong>Admin Active ({testnet.activeStatus})</strong>{" "}
        to <strong>On Ice ({testnet.onIceStatus})</strong>.</p>
      <table className={styles.matrix} aria-labelledby="comparison">
        <thead><tr>
          {["Operation", "Active", "On Ice", "Evidence"].map(label =>
            <th key={label} scope="col" className="micro">{label}</th>)}
        </tr></thead>
        <tbody>
          {[flashLoan, borrow, withdrawCollateral].map(check => <tr key={check.operation}>
            <th scope="row">
              <code>{check.operation}{check === flashLoan && "()"}</code>
              <Quantity value={check.amount} unit={check.asset} />
            </th>
            <td data-label="Active">
              {check === withdrawCollateral ? <Rejection {...withdrawCollateral.active} /> : check.active.result}
              {check === flashLoan && <> ({flashLoan.active.events} events)<small>Callback and repayment</small></>}
            </td>
            <td data-label="On Ice">
              <Rejection {...check.onIce} />
              {check === flashLoan && <small><Digits value={flashLoan.onIce.innerCalls} /> inner calls</small>}
            </td>
            <td>{simulations.evidence}</td>
          </tr>)}
          <tr>
            <th scope="row"><code>{close.operation}</code></th>
            <td data-label="Active">{close.active}</td>
            <td data-label="On Ice">{close.onIce} at <code>L{close.ledger}</code></td>
            <td>Confirmed</td>
          </tr>
        </tbody>
      </table>
      <p className={styles.note}>
        Ordinary <code>Borrow</code> served as a control. Direct withdrawal failed the collateral health check
        {" "}(<code>#{withdrawCollateral.active.code}</code>) in both states.
      </p>
    </div>
  </section>;
}

function Settlement() {
  const s = settlement;
  return <section aria-labelledby="settlement">
    <div className={record.section}>
      <h2 id="settlement">Finalized settlement</h2>
      <p>Dealer funds were in place before the loan opened. No new borrowing at close.</p>
      <div className={styles.balances}>
        <dl className={record.fields}>
          <Field label="Dealer prefunding"><Quantity value={s.preFundedUSDC} unit="USDC" /></Field>
          <Field label="Signed cap"><Quantity value={s.maxUSDC} unit="USDC" /></Field>
          <Field label="Signed payout"><Quantity value={s.agreedXLM} unit="XLM" /></Field>
          <Field label="Dealer received"><Quantity value={s.dealerPayoutXLM} unit="XLM" /></Field>
          <Field label="Refund to dealer"><Quantity value={s.refundUSDC} unit="USDC" /></Field>
          <Field label="Dealer net spend"><Quantity value={s.spentUSDC} unit="USDC" /></Field>
        </dl>
        <dl className={record.fields}>
          <Field label="Remaining collateral"><Quantity value={s.leftInBlendXLM} unit="XLM" /></Field>
          <Field label="Raw collateral shares"><Digits value={rawShares(s.collateralShares)} /></Field>
          <Field label="Raw debt shares"><Digits value={rawShares(s.debtShares)} /></Field>
          <Field label="Borrower wallet before"><Quantity value={s.borrowerWalletBeforeUSDC} unit="USDC" /></Field>
          <Field label="Borrower wallet after"><Quantity value={s.borrowerWalletAfterUSDC} unit="USDC" /></Field>
          <Field label="Borrower network fee"><Quantity value={s.borrowerFeeXLM} unit="XLM" /></Field>
        </dl>
      </div>
    </div>
    <ol className={styles.trail} aria-label="Stellar Expert transactions" role="list">
      {([["Open", transactions.open], ["Set On Ice", transactions.setOnIce]] as const)
        .map(([label, tx]) => <li key={tx.txHash}>
          <a {...newTab} href={tx.expert} title={tx.txHash}>
            {label} <code>L{tx.ledger}</code>
          </a>
        </li>)}
    </ol>
  </section>;
}

function Provenance() {
  return <section aria-labelledby="parity">
    <div className={record.section}>
      <h2 id="parity">Test pool and WASM parity</h2>
      <p>The <strong>Blend V2</strong> test pool used fixed oracle prices and a synthetic test backstop.
        The isolated guard and public Sandbox guard have identical WASM.</p>
      <h3>Read-only Mainnet snapshot</h3>
      <p><strong>{mainnet.name}</strong>, <strong>{mainnet.statusName} ({mainnet.status})</strong> at <code>L{mainnet.ledger}</code>
        <br /><time dateTime={mainnet.timestamp}>{mainnet.timestamp.replace("T", " ").replace(".000Z", " UTC")}</time></p>
      <h3>Contracts and SHA-256 hashes</h3>
      <dl className={record.identifiers}>
        {[
          ["Isolated pool", testnet.pool], ["Isolated guard", testnet.guard],
          ["Public Sandbox pool", provenance.publicPool], ["Public guard", provenance.publicGuard],
          ["Mainnet pool", mainnet.pool], ["Official release", provenance.blendRelease],
          ["Pool source commit", provenance.blendCommit], ["Pool WASM", provenance.blendWasmSha256],
          ["Guard WASM", provenance.guardWasmSha256], ["Flash invocation", flashLoan.invocationSha256],
        ].map(([label, value]) => <Field label={label} key={label}><code><Identifier value={value} /></code></Field>)}
      </dl>
    </div>
  </section>;
}

function Offline() {
  const commands = pack.commands.join("\n");
  return <section id="offline" aria-labelledby="verify">
    <div className={record.section}>
      <div className="spread">
        <h2 id="verify">Testnet summary</h2>
        <a href={"/" + pack.filename} download={pack.filename}>Download summary</a>
      </div>
      <p>Check file integrity, transaction references and settlement arithmetic offline.
        The summary does not verify signatures, ledger inclusion or simulations.</p>
      <dl className={record.identifiers + " " + styles.archive}>
        <Field label="Archive"><code>{pack.filename}</code> (<Digits value={pack.bytes.toLocaleString("en-US")} /> bytes)</Field>
        <Field label={<strong>SHA-256</strong>}><code><Identifier value={pack.sha256} /></code></Field>
      </dl>
      <p>Compare the ZIP checksum before extracting. From the extracted folder, run both commands with
        {" "}<strong>Node.js 22.18</strong> or newer.</p>
      <div className={styles.commands + " " + record.copyRow}>
        <pre><code>{commands}</code></pre>
        <Copy label="Copy verification commands" caption="Copy commands" value={commands} />
      </div>
      <p>To compare amounts with the{" "}
        <Link prefetch={false} href={"/receipt/" + transactions.close.txHash + "?source=saved_archive"}>saved receipt</Link>,
        follow the instructions in <code>NOTICE.txt</code>.</p>
    </div>
  </section>;
}

export default function OnIceProof() {
  return <CompactFigures>
    <article className={record.canvas}>
      <div className={record.frame + " " + styles.proof}>
        <div className={styles.context}>
          <Link prefetch={false} href="/proofs">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"
              strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"><path d="M7 3 2 8l5 5M2 8h12" /></svg>
            All proofs
          </Link>
          <h1 className={styles.headline}>Close a loan in an On Ice pool</h1>
        </div>
        <div className={styles.overview}>
          <CompactFigures icons><Result /></CompactFigures>
          <DeskCard side="end" className="sheet" bodyClassName={styles.playback}>
            <OnIceReplay example={onIceExample} inline />
          </DeskCard>
        </div>
        <DeskCard className={"sheet " + record.sheet}>
          <details className={styles.details}>
            <summary>Simulation comparison</summary>
            <Comparison />
          </details>
          <details className={styles.details}>
            <summary>Settlement details</summary>
            <Settlement />
          </details>
          <details className={styles.details}>
            <summary>Offline verification</summary>
            <Provenance />
            <Offline />
          </details>
        </DeskCard>
      </div>
    </article>
  </CompactFigures>;
}
