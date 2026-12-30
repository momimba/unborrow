import Link from "next/link";
import ice from "../../evidence/on-ice-rehearsal.json";
import guard from "../../records/guard-checks.json";
import legacy from "../../records/receipts/run1-tight.json";
import { archivedRecord } from "../../lib/archive.ts";
import { decodeCancellation } from "../../lib/proof.ts";
import { bundledReceipts, filmedReceiptHash, onboardingReceipt } from "../../lib/receipts.ts";
import { storedReceipt } from "../../lib/receipt-store.ts";
import { hosted } from "../../lib/store.ts";
import { check, GUARD, GUARD_WASM } from "../../lib/terms.ts";
import { Amount, CompactFigures, Quantity } from "../figures";
import DeskCard from "../desk-raster";
import { SettlementCheck } from "../icons";
import { ExplorerLink, Identifier, SettlementLink, Transaction } from "../links";
import { Accordion, DottedTooltip } from "../primitives";
import { BalanceTable, Field, rawShares, RecordPage } from "../record";
import { demo } from "../sandbox/demo";
import record from "../record.module.css";
import styles from "./proofs.module.css";

export const metadata = { title: "Proofs" };

const cases: Record<string, string> = {
  "missing-borrower": "Missing borrower authorization",
  "missing-dealer": "Missing dealer authorization",
  "impossible-payout": "Impossible collateral payout",
  "execute-cancelled": "Execution after cancellation",
  replay: "Replay after settlement",
};

function Verified({ children }: { children: string }) {
  return <dd><SettlementCheck />{children}</dd>;
}

function OnIceProof() {
  const hash = ice.testnet.transactions.close.txHash;
  return <DeskCard as="section" side="start" className="sheet" bodyClassName={styles.panel} aria-labelledby="ice-title">
    <h2 id="ice-title"><Link prefetch={false} href="/proofs/on-ice">
      On Ice
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 18 18" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9h12m-5-5 5 5-5 5" /></svg>
    </Link></h2>
    <p>A dealer closed the loan in an On Ice pool.</p>
    <dl className={styles.results}>
      <div><dt>Pool flash loan</dt><dd>Blocked in simulation</dd></div>
      <div><dt>Dealer-funded close</dt><Verified>Confirmed</Verified></div>
      <div><dt>Residual debt</dt><dd><Quantity value={ice.settlement.residualUSDC} unit="USDC" compact /></dd></div>
    </dl>
    <div className={styles.links}>
      <SettlementLink hash={hash}>Settlement transaction</SettlementLink>
      <Link prefetch={false} href={"/receipt/" + hash + "?source=saved_archive"}>Settlement receipt</Link>
    </div>
  </DeskCard>;
}

function Rejections() {
  return <section className={styles.rejections}>
    <h2>On-chain rejections</h2>
    <p>Network fees paid. No loan changes or collateral transfers.</p>
    <table className={styles.ledger} aria-label="Finalized on-chain rejections">
      <thead><tr>
        <th scope="col" className="micro">Attempt</th>
        <th scope="col" className="micro">Error</th>
        <th scope="col" className="micro">Ledger</th>
        <th scope="col" className="micro">Transaction</th>
      </tr></thead>
      <tbody>{guard.failures.map(f => <tr key={f.txHash}>
        <th scope="row">{cases[f.label]}</th>
        <td><code>{f.reason.replace("HostError: Error(", "").replace(")", "").replace(", ", " ")}</code></td>
        <td><code>L{f.ledger}</code></td>
        <td><Transaction hash={f.txHash} compact /></td>
      </tr>)}</tbody>
    </table>
    <dl className={record.identifiers + " " + styles.identifiers}>
      <Field label="Guard contract"><ExplorerLink type="contract" value={GUARD} /></Field>
      <Field label="Wasm SHA-256"><code><Identifier value={GUARD_WASM} /></code></Field>
    </dl>
  </section>;
}

function GuardChecks() {
  const cancellation = decodeCancellation(archivedRecord(guard.cancellation));
  const rejection = guard.rejection;
  const { before, after } = rejection;
  check(guard.guard === GUARD && guard.wasmHash === GUARD_WASM && guard.failures.length === 5 &&
    before.positionXdr === after.positionXdr && before.debtShares === after.debtShares &&
    before.collateralShares === after.collateralShares && rejection.error.includes("#8"),
    "Saved Testnet evidence mismatch.");

  return <DeskCard as="section" side="end" className="sheet" bodyClassName={styles.panel} aria-labelledby="guard-title">
    <h2 id="guard-title">Guard checks</h2>
    <p>No loan changes in {guard.failures.length} on-chain rejections.</p>
    <dl className={styles.results}>
      <div><dt>Dealer cancellation</dt><Verified>Finalized</Verified></div>
      <div><dt>Execution after cancellation</dt><dd>Blocked in simulation</dd></div>
      <div><dt>Collateral transfers</dt><dd>None</dd></div>
    </dl>
    <Accordion title="guard checks">
      <div className={styles.events}>
        <div>
          <div>
            <h2>Dealer cancellation</h2>
            <small>Finalized <code>L{cancellation.ledger}</code></small>
          </div>
          <div>
            <Amount raw={cancellation.fee} asset="XLM" compact />
            <small>Dealer network fee</small>
          </div>
          <Transaction hash={cancellation.txHash} compact />
        </div>
        <div>
          <div>
            <h2>Execution after cancellation</h2>
            <small>RPC simulation <code>L{rejection.ledger}</code></small>
          </div>
          <div>
            <span>Blocked <code>#8</code></span>
            <small>No fee</small>
          </div>
          <span>Loan open<small>Wallets unchanged</small></span>
        </div>
      </div>
      <div className={styles.attempt}>
        <BalanceTable title="Raw shares" rows={[
          { label: <DottedTooltip tip="Raw debt shares immediately before and after the simulated close.">Debt</DottedTooltip>,
            before: rawShares(before.debtShares), after: rawShares(after.debtShares) },
          { label: "Collateral", before: rawShares(before.collateralShares), after: rawShares(after.collateralShares) },
        ]} />
      </div>
      <Rejections />
    </Accordion>
  </DeskCard>;
}

function ArchivedReceipts() {
  const receipts = [...bundledReceipts].sort((a, b) => b.ledger - a.ledger);
  return <div className={styles.archive}>
    <Accordion title={receipts.length + " archived Testnet receipts"}>
      <nav aria-label="Archived receipts">
        {receipts.map(({ txHash, ledger }) =>
          <Link prefetch={false} key={txHash} href={"/receipt/" + txHash + "?source=saved_archive"}>
            {txHash === ice.testnet.transactions.close.txHash ? "On Ice" :
              txHash === legacy.txHash ? "Blend V2 Legacy" : "Blend V2.1"}
            <code>L{ledger}</code>
          </Link>)}
      </nav>
    </Accordion>
  </div>;
}

export default async function Proofs() {
  // The filmed close is stored separately from the bundled receipts.
  const localFilm = process.env.NODE_ENV === "development" && !hosted() && await storedReceipt(filmedReceiptHash);
  const filmedOrigin = localFilm ? "" : "https://unborrow.vercel.app";
  return <CompactFigures icons><RecordPage title="Proofs"
    actions={<>
      <Link prefetch={false} href={"/receipt/" + demo.txHash + "?source=saved_archive"}>Example receipt</Link>
      <a href={filmedOrigin + "/receipt/" + filmedReceiptHash + "?source=saved_archive"}>Filmed receipt</a>
    </>}>
    <div className={styles.overview}>
      <OnIceProof />
      <GuardChecks />
    </div>
    <div className={styles.archive}>
      <nav aria-label="Blend V2.1 test loan, 30 December 2026">
        <Link prefetch={false} href={"/receipt/" + onboardingReceipt.txHash + "?source=saved_archive"}>
          Blend V2.1, 30 Dec 2026 <code>L{onboardingReceipt.ledger}</code>
        </Link>
        <a href="/settlement-6524849.json" download>Two offers and five transactions <code>JSON</code></a>
      </nav>
    </div>
    <ArchivedReceipts />
  </RecordPage></CompactFigures>;
}
