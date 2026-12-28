import Link from "next/link";
import type { SandboxProof } from "../../lib/sandbox.ts";
import { v21 } from "../../lib/exit/market.ts";
import { demo as example } from "./demo";
import { GUARD, PRINCIPAL, SANDBOX_DEPOSIT, type Terms } from "../../lib/terms.ts";
import { observations, type Display } from "./restoration";
import { Observation, Xdr } from "../controls";
import { Amount, Digits } from "../figures";
import { ExplorerLink, Identifier, Transaction } from "../links";
import { Accordion } from "../primitives";
import { Field } from "../record";
import record from "../record.module.css";
import styles from "./sandbox.module.css";

type Before = SandboxProof["before"];

function Comparison({ before }: { before: Before }) {
  const { comparison, market, metrics } = before;
  const swap = market.status === "EXECUTABLE";
  return <div className={styles.comparison}>
    <p>{swap ? "Thin liquidity can push Soroswap’s quote above the pool’s oracle value." :
      "No verified Soroswap quote was available. The comparison uses the pool’s oracle only."}</p>
    <div className={styles.columns}>
      <dl className={record.fields}>
        <Field label="USDC needed"><Amount raw={before.accruedDebt} asset="USDC" /></Field>
        <Field label="Oracle illustration"><Amount raw={metrics.illustrativeOracleXlm} asset="XLM" /></Field>
        <Field label="Total collateral"><Amount raw={metrics.totalCollateralXlm} asset="XLM" /></Field>
      </dl>
      <dl className={record.fields}>
        <Field label={swap ? "Exact swap input" : "Oracle-based request"}>
          <Amount raw={comparison.requestedXlm} asset="XLM" />
        </Field>
        <Field label="Amount vs. collateral">{comparison.coverage === "EXCEEDS_TOTAL_COLLATERAL" ?
          "Exceeds total collateral" : "Within total collateral"}</Field>
        <Field label="Amount checked by pool"><Amount raw={comparison.simulatedXlm} asset="XLM" /></Field>
        <Field label="Withdrawal simulation">{comparison.error ?
          <>Blocked ({comparison.error.name} <code>#{comparison.error.code}</code>)</> : "Allowed"}</Field>
      </dl>
    </div>
    <p>Both checks ran at <code>L{before.ledger}</code>. No swap or withdrawal was submitted.</p>
  </div>;
}

function Accounts({ terms: t, dealers, recipient }: { terms: Terms; dealers?: string[]; recipient?: string }) {
  return <Accordion title="Accounts and contracts">
    <dl className={record.identifiers}>
      <Field label="Borrower"><code><Identifier value={t.borrower} /></code></Field>
      {dealers ? dealers.map((dealer, i) => <Field key={dealer} label={"Dealer " + (i ? "B" : "A")}>
        <code><Identifier value={dealer} /></code>
      </Field>) : <Field label="Dealer"><code><Identifier value={t.dealer} /></code></Field>}
      {recipient && <Field label="Loan recipient"><code><Identifier value={recipient} /></code></Field>}
      <Field label="Guard contract"><ExplorerLink type="contract" value={t.guard} /></Field>
      <Field label="Lending pool"><ExplorerLink type="contract" value={t.pool} /></Field>
    </dl>
  </Accordion>;
}

export function TechnicalDetails({ data, closed, demo }: { data: Display; closed: boolean; demo: boolean }) {
  const { result, hash } = data;
  const { quote, loan } = observations(data);
  const comparison = "comparison" in data ? data.comparison : undefined;
  const showingDealer = !("comparison" in data) || data.selected === quote?.id;
  const before = showingDealer ? quote?.sandbox?.before : undefined;
  const terms = result?.terms ?? quote?.terms;
  const ledger = "ledger" in data ? data.ledger : undefined;
  const blocked = before?.payout.status === "REJECTED" && before.payout.error;
  const review = quote?.before;
  const after = result && data.proof?.after;
  return <div className={styles.technical}>
    <Accordion title="Technical details">
      {blocked && <p className={styles.withdrawal}>Direct withdrawal blocked in simulation</p>}
      {!terms && <dl className={record.fields}>
        <Field label="Opening deposit"><Amount raw={demo ? example.opening.collateral : SANDBOX_DEPOSIT} asset="XLM" /></Field>
        <Field label="Opening principal"><Amount raw={demo ? example.opening.debt : PRINCIPAL} asset="USDC" /></Field>
        <Field label="Guard contract"><ExplorerLink type="contract" value={demo ? v21.guard : GUARD} compact /></Field>
      </dl>}
      <dl className={record.fields}>
        {ledger && <Field label={data.step === "tx-failed" ? "Failure ledger" : "Latest check"}>
          <code>L{ledger}</code>
        </Field>}
        {data.step === "restored" && <Field label="Verification">
          {data.result.verificationSource === "saved_archive" ? "Archived settlement" : "Live RPC"}
        </Field>}
        {comparison?.offers.map((offer, i) => !offer.issue &&
          <Field key={offer.id} label={"Dealer " + (i ? "B" : "A") + " simulation"}>
            <code>L{offer.simulationLedger}</code>
          </Field>)}
        {showingDealer && quote?.signedAt && <Field label="Dealer signed"><code>L{quote.signedAt.ledger}</code></Field>}
        {before && <Field label="Borrower wallet"><Amount raw={before.walletUsdc} asset="USDC" /></Field>}
        {result && <>
          {!closed && <Field label="Signed cap"><Amount raw={result.terms.cap} asset="USDC" /></Field>}
          <Field label="Dealer refund"><Amount raw={result.refund} asset="USDC" /></Field>
          <Field label="Residual debt"><Amount raw={result.residualDebt} asset="USDC" /></Field>
          <Field label="Residual debt shares"><Digits value={result.residualShares} /></Field>
        </>}
        {data.step === "close" && data.accruedDebt &&
          <Field label="Accrued debt"><Amount raw={data.accruedDebt} asset="USDC" /></Field>}
        {(data.step === "done" || data.step === "restored") && data.linked && quote && <Field label="Quote"><Link prefetch={false}
          href={"/quote/" + encodeURIComponent(quote.id)}>Settled quote</Link></Field>}
      </dl>
      <dl className={record.identifiers + " " + record.evidence + " " + styles.transactions}>
        {loan && <Field label="Loan tx"><Transaction hash={loan} /></Field>}
        {hash && <Field label="Settlement hash">
          <code><Identifier value={hash} /></code>
        </Field>}
      </dl>
      {before && <Accordion title="Withdrawal evidence">
        <dl className={record.fields}>
          <Field label="Simulation ledger"><code>L{before.payout.ledger}</code></Field>
          <Field label="Simulated withdrawal"><Amount raw={before.payout.simulatedXlm} asset="XLM" /></Field>
          {before.payout.error && <Field label="Pool diagnostic"><code>{before.payout.error.message}</code></Field>}
        </dl>
        <Xdr label="Withdrawal event XDR" data={before.payout.withdrawalXdr} />
        {before.payout.error && <Xdr label="Diagnostic XDR" data={before.payout.error.diagnosticXdr} />}
      </Accordion>}
      {before && <Accordion title="Soroswap comparison"><Comparison before={before} /></Accordion>}
      {showingDealer && quote?.signedAt && <Accordion title="Position snapshots">
        <div className={styles.snapshots}>
          <Observation title="At dealer signature" data={quote.signedAt} />
          {review && <Observation title="Before borrower signature" data={review} />}
          {after && <Observation title="After settlement" data={after} />}
        </div>
      </Accordion>}
      {terms && <Accounts terms={terms} dealers={comparison?.offers.map(o => o.dealer)}
        recipient={quote?.sandbox?.competition?.recipient} />}
    </Accordion>
  </div>;
}
