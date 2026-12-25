import { bestOffer, type OfferIssue } from "../../lib/competition.ts";
import { Amount, CompactFigures } from "../figures";
import { ReviewTerms } from "../position";
import panel from "../position.module.css";
import type { Choice, Review } from "./settlement";
import styles from "./sandbox.module.css";

const issues: Record<OfferIssue, string> = {
  expired: "Expired", cancelled: "Cancelled", cap: "Repayment cap exceeded",
  funds: "Insufficient USDC", changed: "Terms or position changed", unavailable: "Check failed", fee: "Fee limit exceeded",
};

export function Offers({ data, choose, demo }: {
  data: Pick<Review, "step" | "comparison" | "selected">;
  choose?: (choice: Choice) => void;
  demo?: boolean;
}) {
  const { comparison, step, selected } = data;
  const { offers, debt, ledger, cap, expiryLedger } = comparison;
  const best = bestOffer(comparison);
  const fees = new Set(offers.flatMap(o => o.issue ? [] : [o.maxFee]));
  const sharedFee = fees.size === 1 ? [...fees][0] : undefined;
  const paused = step !== "review" || !choose;
  const available = offers.filter(o => !o.issue).length;

  return <>
    <CompactFigures icons>
      <dl className={styles.reference} aria-label="Loan position">
        <div className="debt-row">
          <dt>{demo ? "Debt to repay" : <>Debt at <code>L{ledger}</code></>}</dt>
          <dd><Amount raw={debt} asset="USDC" compact /></dd>
        </div>
      </dl>
      <div role="group" aria-label="Dealer offers" aria-busy={step !== "review"} className={styles.offers}>
        {offers.map((offer, i) => <button key={offer.id} type="button" className={styles.offer}
          autoFocus={demo && i === 0}
          aria-pressed={selected === offer.id} disabled={paused || !!offer.issue}
          onClick={() => choose?.({ select: offer.id })}>
          <span className={styles.identity}>
            <span>Dealer {i ? "B" : "A"}</span>
            {best === offer.id && <small>Best terms</small>}
          </span>
          {!demo && <code title={offer.dealer}>{offer.dealer.slice(0, 6)}…{offer.dealer.slice(-5)}</code>}
          <span className={styles.metric}>Payout <Amount raw={offer.payout} asset="XLM" /></span>
          {offer.issue ? <span className={styles.issue}>Unavailable. {issues[offer.issue]}</span> : <>
            <span className={styles.metric}>Est. remaining collateral <Amount raw={offer.remaining} asset="XLM" /></span>
            {!sharedFee && <span className={styles.metric}>Max fee debit <Amount raw={offer.maxFee} asset="XLM" /></span>}
          </>}
        </button>)}
      </div>
    </CompactFigures>
    {!demo && <ReviewTerms cap={cap} expiry={expiryLedger} debtShares={comparison.debtShares}
      maxFee={sharedFee} inactive={!sharedFee} feeLabel="Maximum fee debit" />}
    {available !== 2 && <div className={panel.funding}>
      <span role="alert">{available ? "One offer available" : "No offers available"}</span>
      {!!available && <button type="button" className="text-button" disabled={paused}
        onClick={() => choose?.("refresh")}>Request new quotes</button>}
    </div>}
  </>;
}
