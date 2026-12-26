"use client";

import { use, useLayoutEffect, useRef } from "react";
import { quoteHash } from "../../lib/codec.ts";
import { price } from "../../lib/exit/rules.ts";
import type { Comparison, OfferView, Selection } from "../../lib/exit/types.ts";
import { Amount, CompactFigures, Digits } from "../figures";
import { localReview } from "../local-review";
import { DottedTooltip, Help } from "../primitives";
import { shortId, ValueId } from "../value-id";
import { DebtShares, RemainingLabel, useElapsed, When } from "./shared";
import styles from "./exit.module.css";
import ui from "./offers.module.css";

export function offerCount(comparison: Comparison) {
  return comparison.offers.filter(o => o.outcome !== "declined").length;
}

function ComparisonStatus({ offers }: { offers: OfferView[] }) {
  const submitted = offers.filter(o => o.outcome !== "declined");
  if (!submitted.length || submitted.some(o => o.outcome === "eligible")) return null;
  if (submitted.some(o => o.outcome === "waiting for accrual")) {
    return <p className={ui.waiting} role="status">Waiting for accrual</p>;
  }
  if (submitted.some(o => o.outcome === "unavailable")) return null;
  return <h4>No match</h4>;
}

function OfferAmounts({ offer, debt, archived }: { offer: OfferView; debt: string; archived: boolean }) {
  return <>
    {offer.retained && <CompactFigures icons={!archived}>
      <dl className={ui.retained} data-primary="">
        <div><dt><RemainingLabel /></dt><dd><Amount raw={offer.retained} asset="XLM" /></dd></div>
      </dl>
    </CompactFigures>}
    <dl className={styles.rows + " " + ui.terms}>
      {offer.payout && <div><dt aria-label="Dealer payout"><span className={ui.full}>Dealer </span>payout</dt><dd><Amount raw={offer.payout} asset="XLM" /></dd></div>}
      {offer.gross && <div><dt aria-label="Max gross fee" title="Max gross fee">Max <span className={ui.full}>gross </span>fee</dt><dd><Amount raw={offer.gross} asset="XLM" /></dd></div>}
      {offer.expiryLedger && <div><dt>Last ledger</dt><dd><Digits value={offer.expiryLedger} /></dd></div>}
      {offer.payout && <div>
        <dt aria-label="Est. price" title="Estimated price in XLM per USDC">
          <span className={ui.full}>Est. price</span><span className={ui.narrow}>XLM/USDC</span>
        </dt>
        <dd><Digits value={price(offer.payout, debt)} /><span className={ui.full}> XLM/USDC</span></dd>
      </div>}
    </dl>
  </>;
}

function useOfferGrid(order: string[] | undefined, hasReady: boolean) {
  const list = useRef<HTMLDivElement>(null);
  const pending = useRef<{ order: string[]; width: number; top: number; rows: string } | null>(null);
  useLayoutEffect(() => {
    const grid = list.current;
    const before = pending.current;
    pending.current = null;
    if (!order || !grid) return;
    if (!hasReady) {
      pending.current = { order, width: grid.offsetWidth, top: grid.offsetTop, rows: getComputedStyle(grid).gridTemplateRows };
      return;
    }
    // A wrapped badge can disappear when the other dealer becomes cheaper.
    // Keep its space until the next manual comparison, including on narrow screens.
    const headings = [...grid.querySelectorAll<HTMLElement>("." + ui.offerHeading)];
    const heights = headings.map(el => el.getBoundingClientRect().height);
    headings.forEach((el, i) => { el.style.minHeight = heights[i] + "px"; });
    // If every offer was waiting, the shared notice goes away as the first
    // prices and controls appear. Ease that one resize like the surrounding desk.
    let resize: Animation | undefined;
    if (before?.order === order && before.width === grid.offsetWidth && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      resize = grid.animate({
        marginTop: [before.top - grid.offsetTop + "px", "0px"],
        gridTemplateRows: [before.rows, getComputedStyle(grid).gridTemplateRows],
      }, { duration: 210, easing: "ease-out" });
      grid.setAttribute("data-moving", "");
      resize.onfinish = () => grid.removeAttribute("data-moving");
    }
    return () => {
      resize?.cancel();
      grid.removeAttribute("data-moving");
      headings.forEach(el => { el.style.minHeight = ""; });
    };
  }, [order, hasReady]);
  return list;
}

export function Offers({ comparison: c, order, cap, busy, select, winner }: {
  comparison: Comparison; order?: string[]; cap: string; busy: boolean; select?: (hash: string) => void; winner?: string;
}) {
  const stale = useElapsed(select ? c.asOf + 30 : undefined);
  // The server ranks each fresh comparison. Keep the cards in their original
  // slots during background reads, even when a different dealer takes the lead.
  const ready = c.offers.filter(o => o.outcome === "eligible");
  const ranked = ready.length >= 2 && !c.offers.some(o => o.outcome === "waiting for accrual");
  const rows = order ? c.offers.toSorted((a, b) => order.indexOf(a.dealer) - order.indexOf(b.dealer)) : c.offers;
  const allWaiting = !winner && !stale && c.offers.every(o => o.outcome === "waiting for accrual");
  const list = useOfferGrid(order, ready.length > 0);
  const balance = order && ready.length > 0 && rows.every(o => o.outcome === "eligible" || o.outcome === "waiting for accrual");
  return <section className={ui.offers} aria-label="Dealer comparison">
    <div className={ui.comparisonHeading}>
      <h4>Comparison</h4>
      <Help label="How offers are ranked">
        Eligible offers rank by remaining collateral minus the maximum network fee in XLM.
        Your wallet pays the fee. Ties favor a lower fee, then a lower quote hash.
      </Help>
      <span className={ui.ledger}>
        <DottedTooltip tip={<When seconds={c.asOf} date />}>Ledger {c.ledger}</DottedTooltip>
      </span>
    </div>
    <dl className={styles.rows + " " + ui.terms}>
      <div><dt>Est. repayment</dt><dd><Amount raw={c.debt} asset="USDC" /></dd></div>
      <div><dt>Repayment cap</dt><dd><Amount raw={cap} asset="USDC" /></dd></div>
    </dl>
    {stale ? <p role="status">Refresh the comparison to check current funding and fees.</p> :
      !winner && <ComparisonStatus offers={c.offers} />}
    <div ref={list} className={ui.list} data-pair={c.offers.length > 1 || undefined} data-balance={balance || undefined}>
      {rows.map(o => {
        const dealer = shortId(o.dealer);
        const selected = !!winner && winner === o.hash;
        const leading = !winner && !stale && ready[0] === o;
        const waiting = o.outcome === "waiting for accrual";
        return <article key={o.dealer} className={ui.offer} data-highlight={selected || leading}
          aria-label={"Dealer " + dealer}>
          <div className={"spread " + ui.offerHeading}>
            <ValueId value={o.dealer} label={"dealer " + dealer} compact={c.offers.length > 1} />
            {(leading || selected) ? <span className={styles.status} data-ready="true">
              {selected ? "Selected" : ranked ? "Best terms" : "Ready to close"}
            </span> : !allWaiting && o.outcome !== "eligible" &&
              <span className={ui.outcome}>{waiting ? "Waiting for accrual" : o.outcome}</span>}
          </div>
          {o.earliestLedger && <p><DottedTooltip tip="The debt must also increase after the dealer signs.">
            Refresh at ledger {o.earliestLedger} or later
          </DottedTooltip></p>}
          {o.outcome !== "declined" && <OfferAmounts offer={o} debt={c.debt} archived={!!winner} />}
          {select && !stale && o.outcome === "eligible" && o.hash &&
            <button type="button" className={"button wide " + (leading ? "primary" : "secondary")}
              aria-label={"Select offer from " + dealer} disabled={busy} onClick={() => select(o.hash!)}>
              Select offer
            </button>}
        </article>;
      })}
    </div>
  </section>;
}

export function TransactionHash({ hash }: { hash: string }) {
  return <div><dt>Transaction hash</dt><dd>
    {hash && !/^(.)\1+$/.test(hash) ? <ValueId label="transaction hash" value={hash} /> : "Unavailable"}
  </dd></div>;
}

export function Review({ selection: s, busy, sign, refresh, expiresAt }: {
  selection: Selection; busy: boolean; sign: () => void; refresh: () => void; expiresAt: number;
}) {
  const preview = process.env.NODE_ENV === "development" && localReview ? use(localReview).closePreview : undefined;
  const chosen = s.comparison.offers.find(o => o.hash === quoteHash(s.terms))!;
  return <section className={ui.review} aria-label="Selected offer">
    <div className={ui.summary}>
      <h4>Close summary</h4>
      <dl className={styles.rows + " " + ui.terms}>
        <div><dt>Selected dealer</dt><dd><ValueId value={s.terms.dealer} label="selected dealer" /></dd></div>
        <div><dt>Payout</dt><dd><Amount raw={s.terms.payout} asset="XLM" /></dd></div>
        {chosen.retained && <div><dt><RemainingLabel /></dt><dd><Amount raw={chosen.retained} asset="XLM" /></dd></div>}
        <div><dt>Est. repayment</dt><dd><Amount raw={s.comparison.debt} asset="USDC" /></dd></div>
        <div><dt>Dealer cap</dt><dd><Amount raw={s.terms.cap} asset="USDC" /></dd></div>
        <div><dt>Your max gross fee</dt><dd><Amount raw={s.gross} asset="XLM" /></dd></div>
        <div><dt>Last ledger</dt><dd><Digits value={s.terms.expiryLedger} /></dd></div>
        <div><dt>Last valid time</dt><dd><When seconds={expiresAt - 1} date /></dd></div>
      </dl>
    </div>
    <details className={styles.disclosure}>
      <summary>Transaction details</summary>
      <div className={styles.detailBody}>
        <dl className={styles.rows}>
          <DebtShares value={s.terms.debtShares} />
          <div><dt>Guard</dt><dd><ValueId value={s.terms.guard} label="Guard" /></dd></div>
          <div><dt>Pool</dt><dd><ValueId value={s.terms.pool} label="Pool" /></dd></div>
          <div><dt>Quote nonce</dt><dd><ValueId value={s.terms.nonce} label="quote nonce" /></dd></div>
          <TransactionHash hash={s.txHash} />
        </dl>
        {s.txHash && <p>The hash identifies the prepared transaction. Settlement is unconfirmed.</p>}
      </div>
    </details>
    {s.enabled ? <button className="button primary wide" disabled={busy} onClick={sign}>Sign and submit close</button> :
      preview ?? <p className={ui.waiting}>Live settlement is disabled on this preview</p>}
    <button className="text-button" disabled={busy} onClick={refresh}>Recheck selected offer</button>
  </section>;
}
