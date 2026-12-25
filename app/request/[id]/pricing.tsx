"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { check } from "../../../lib/terms.ts";
import { collateralAfter } from "../../../lib/collateral.ts";
import { parseAmount } from "../../../lib/exit/limits.ts";
import { checkTicket, type Ticket } from "../../../lib/exit/message.ts";
import { checkDraft, price } from "../../../lib/exit/rules.ts";
import type { DealerRequest, Draft, Funding } from "../../../lib/exit/types.ts";
import { Amount, Digits } from "../../figures";
import { Coin, SettlementCheck } from "../../icons";
import { DottedTooltip, Help } from "../../primitives";
import { DeskIcon, usePanelChange } from "../../desk-workspace";
import { StatusText, useWallet, WalletNotice } from "../../wallet-ui";
import { fetchJson, now, RemainingLabel, RequestError, useElapsed, When } from "../../exit/shared";
import styles from "../../exit/exit.module.css";

function inputAmount(text: string) {
  try { return parseAmount(text); } catch { return; }
}

// Keep the response and its replacement on the same baseline as the form.
// Measure only the live editor. Never retain a draft or an inactive form.
function useOfferSize(editing: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    if (!editing) {
      const clear = () => panel.style.removeProperty("--offer-height");
      window.addEventListener("resize", clear);
      return () => window.removeEventListener("resize", clear);
    }
    const remember = () => panel.style.setProperty("--offer-height", panel.getBoundingClientRect().height + "px");
    remember();
    const observer = new ResizeObserver(remember);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [editing]);
  return ref;
}

export function Pricing({ request: r }: { request: DealerRequest }) {
  const wallet = useWallet();
  const { who: dealer, report, run } = wallet;
  const [funds, setFunds] = useState<Funding>();
  const [version, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [declining, decline] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [uncertain, setUncertain] = useState<{ nonce: string; label: string }>();
  const endpoint = "/api/dealer/" + r.id;
  const busy = wallet.busy || loading;
  const stale = useElapsed(funds && Math.min(funds.asOf + 30, draft?.ticket.validUntil ?? Infinity));
  const payout = inputAmount(text);
  const fits = !!(funds && payout && BigInt(payout) <= BigInt(funds.room));
  const retained = fits && funds && payout ?
    collateralAfter(BigInt(r.collateralShares), BigInt(funds.bRate), BigInt(payout)).remaining : undefined;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setDraft(undefined);
    setFailure("");
    fetchJson<Funding>(endpoint, { action: "inspect", dealer })
      .then(f => { if (active) setFunds(f); })
      .catch(() => {
        if (!active) return;
        setFunds(undefined);
        setFailure("Couldn’t verify this position and wallet. Refresh to try again.");
      })
      .finally(() => {
        if (!active) return;
        setOutcome("");
        setLoading(false);
      });
    return () => { active = false; };
  }, [dealer, endpoint, version]);

  function reset() {
    wallet.clear();
    decline(false);
    setOutcome("");
    setDraft(undefined);
  }
  async function preview() {
    check(fits && payout, "Enter a feasible XLM payout.");
    report("Simulating offer");
    const result = await fetchJson<Draft>(endpoint, { action: "preview", dealer, payout });
    checkDraft(r, result, dealer, payout, now());
    setFunds(result.funding);
    setDraft(result);
    report("");
  }
  async function outcomeOf(nonce: string, label: string) {
    const result = await fetchJson<{ recorded: boolean }>(endpoint, { action: "outcome", dealer, nonce });
    if (!result.recorded) throw new Error("Response unconfirmed. Check again before replacing it.");
    reset();
    setOutcome(label);
    setUncertain(undefined);
  }
  async function save(ticket: Ticket, body: object, label: string) {
    report("Saving response");
    try {
      const result = await fetchJson<{ recorded: boolean }>(endpoint, { dealer, ...body });
      check(result.recorded, "Unconfirmed response.");
      reset();
      setOutcome(label);
    } catch (e) {
      if (e instanceof RequestError && e.status < 500) { setDraft(undefined); throw e; }
      setUncertain({ nonce: ticket.nonce, label });
      await outcomeOf(ticket.nonce, label);
    }
  }
  async function signOffer() {
    const signer = wallet.signing();
    check(draft && payout && !stale, "Refresh the pricing preview.");
    checkDraft(r, draft, dealer, payout, now());
    report("Approve in wallet");
    const signedEntry = await signer.authorizeDealer(draft.quote, dealer);
    if (!signer.isCurrent()) return;
    await save(draft.ticket, { action: "offer", draft, signedEntry }, "Offer recorded");
  }
  async function signDecline() {
    const signer = wallet.signing();
    const { ticket } = await fetchJson<{ ticket: Ticket }>(endpoint, { action: "declineChallenge", dealer });
    report("Decline in wallet");
    checkTicket(ticket, "decline", r.id, dealer, now(), r.guard);
    const { signature } = await signer.authenticateAction(ticket, "decline", r.id, dealer);
    if (!signer.isCurrent()) return;
    await save(ticket, { action: "decline", ticket, signature }, "Decline recorded");
  }
  const simulated = !!draft && !stale && !loading;
  const editing = !!funds?.ready && !outcome && !uncertain && !loading && !failure;
  const blocked = funds && !funds.ready;
  const panel = useOfferSize(editing && !wallet.error);
  usePanelChange(loading ? "loading" : wallet.error || outcome || uncertain || editing);
  const action = simulated ? "Sign offer" : !text ? "Enter payout amount" :
    !payout ? "Invalid payout" : !fits ? "Payout too high" : "Preview offer";
  const reason = !text ? "Enter a payout to preview your offer" : !payout ?
    "Enter a positive amount with up to 7 decimals" : !fits ? "Above the available payout" :
    stale ? "Refresh the simulation to continue" : "";
  // Keep the last screen visible but read-only until the recheck completes.
  // Drop the authorization preview immediately, even if the request fails.
  function refreshBalance() {
    wallet.clear();
    decline(false);
    setDraft(undefined);
    setLoading(true);
    refresh(n => n + 1);
  }
  const offerTerms = funds && <dl className={styles.rows}>
    <div><dt>Est. price</dt><dd>{fits && payout ?
      <><Digits value={price(payout, funds.debt)} /> XLM/USDC</> : "—"}</dd></div>
    <div><dt><RemainingLabel /></dt><dd>{retained !== undefined ?
      <Amount raw={retained} asset="XLM" /> : "—"}</dd></div>
  </dl>;
  return <section ref={panel} className={styles.pricing} aria-label="Dealer pricing"
    data-checking={loading || undefined} data-result={!!outcome || !!uncertain || undefined}>
    <div className="spread">
      <h2 className={outcome ? styles.success : undefined}>
        {outcome && <SettlementCheck />}{outcome || "Your offer"}
      </h2>
      {!outcome && !uncertain && !blocked && <button className={styles.utility} type="button" disabled={busy} onClick={refreshBalance}>
        <DeskIcon name="refresh" />Refresh balance
      </button>}
    </div>
    {outcome || uncertain ? <>
      {(outcome || uncertain?.label) === "Offer recorded" && funds && payout && <>
        <div className={styles.funding}>
          <dl className={styles.rows}>
            <div><dt>Offered payout</dt><dd><Amount raw={payout} asset="XLM" /></dd></div>
            <div><dt>Required funding cap</dt><dd><Amount raw={r.repaymentCap} asset="USDC" /></dd></div>
            <div><dt>Last valid ledger</dt><dd><Digits value={funds.expiryLedger} /></dd></div>
          </dl>
        </div>
        {offerTerms}
      </>}
      {uncertain ? <>
        <div className={styles.responseNote}>
          {!wallet.error && <p role="status">Response unconfirmed. Check its status before replacing it.</p>}
          <WalletNotice status={wallet.status} error={wallet.error} />
        </div>
        <button className="button secondary wide" disabled={busy}
          onClick={() => run(() => outcomeOf(uncertain.nonce, uncertain.label))}>Check response</button>
      </> : <>
        <p className={styles.responseNote} role="status">
          Only your latest response counts.{" "}
          <span>Earlier authorizations can remain valid until their ledger expiry.</span>
        </p>
        <button className="button secondary wide" type="button" disabled={busy} onClick={refreshBalance}>
          <DeskIcon name="refresh" />{loading ? "Checking balance" : "Replace response"}
        </button>
      </>}
    </> : loading && !funds ? <p role="status">Checking position and wallet</p> :
      failure ? <p role="alert" className={styles.error}>{failure}</p> : funds && <>
        <FundingSummary funds={funds} cap={r.repaymentCap} checking={loading} />
        {blocked && <>
          <dl className={styles.rows + " " + styles.balanceCheck}>
            <div><dt>Balance checked</dt><dd><When seconds={funds.asOf} /></dd></div>
            <div><dt>Checked ledger</dt><dd><Digits value={funds.ledger} /></dd></div>
          </dl>
          <button className="button primary wide" type="button" disabled={busy} onClick={refreshBalance}>
            <DeskIcon name="refresh" />Refresh balance
          </button>
        </>}
        {funds.ready && <form className={styles.form} data-declining={declining || undefined} onSubmit={event => {
          event.preventDefault();
          if (!declining && !busy && fits) void run(simulated ? signOffer : preview);
        }}>
          <div>
            <label htmlFor="dealer-payout">Collateral payout to you</label>
            <div className={styles.entry}>
              <input id="dealer-payout" placeholder="Enter payout amount" inputMode="decimal" autoComplete="off"
                spellCheck={false} value={text} disabled={busy || declining} aria-invalid={!!text && !fits}
                aria-describedby={reason && !declining ? "payout-hint" : undefined}
                onChange={event => { reset(); setText(event.target.value); }} />
              <span><Coin asset="XLM" />XLM</span>
            </div>
          </div>
          {offerTerms}
          <OfferStatus funds={funds} simulated={simulated} declining={declining} stale={stale} empty={!text}
            status={wallet.status} reason={reason} invalid={!!text && !fits} />
          <div className={styles.actions}>
            {declining ? <>
              <button type="button" className="button secondary danger" disabled={busy}
                aria-describedby="decline-note" onClick={() => run(signDecline)}>Sign decline</button>
              <button type="button" className="button secondary" disabled={busy} onClick={reset}>Go back</button>
            </> : <>
              <button type="submit" className="button primary wide" disabled={busy || !fits}
                aria-describedby={simulated ? "signing-ledgers signing-note" : reason ? "payout-hint" : undefined}>
                <span key={action} className={styles.actionLabel}>{action}</span>
              </button>
              <button className="button secondary" type="button" disabled={busy}
                onClick={() => { reset(); decline(true); }}>Decline</button>
            </>}
          </div>
        </form>}
      </>}
    {!uncertain && <WalletNotice status={editing ? "" : wallet.status} error={wallet.error} />}
  </section>;
}

// Keep the same space for the estimate, the checked terms and the decline prompt.
// Only a fresh, checked draft can be described as a successful simulation.
function OfferStatus({ funds, simulated, declining, stale, status, reason, invalid, empty }: {
  funds: Funding; simulated: boolean; declining: boolean; stale: boolean;
  status: string; reason: string; invalid: boolean; empty: boolean;
}) {
  const hint = !declining && !!reason;
  return <div className={styles.simulation} role="status">
    <strong data-passed={simulated && !status}>
      {status ? <StatusText message={status} /> : declining ? "Decline request?" :
        simulated ? <><SettlementCheck />Simulation passed</> :
          <><DeskIcon name="clock" />{stale ? "Refresh needed" : "Offer validity"}</>}
    </strong>
    <div className={styles.validity}>
      <dl id="signing-ledgers" aria-hidden={declining}>
        <div><dt>{stale ? "Checked ledger" : "Current ledger"}</dt><dd>{funds.ledger}</dd></div>
        <div><dt>{simulated ? "Last valid ledger" : "Est. last ledger"}</dt><dd>{funds.expiryLedger}</dd></div>
      </dl>
      {declining && <span>Signing replaces your response. You can leave without signing.</span>}
    </div>
    {empty && !declining ? <span id="payout-hint" hidden>{reason}</span> :
      <p id={declining ? "decline-note" : simulated ? "signing-note" : hint ? "payout-hint" : undefined}
        role={hint && invalid ? "alert" : undefined}>
        {!hint && <DeskIcon name="warning" />}
        {declining ? "Declining can’t revoke an earlier spending authorization." :
          reason || "Replacing this offer won’t revoke authorization before expiry."}
      </p>}
  </div>;
}

function FundingSummary({ funds, cap, checking }: { funds: Funding; cap: string; checking: boolean }) {
  const reason = funds.spendable === null ? "No authorized USDC trustline" :
    BigInt(funds.spendable) < BigInt(cap) ? "Insufficient USDC balance" :
    "Pricing unavailable. Check your signer permissions and time left.";
  return <div className={styles.funding}>
    <dl className={styles.rows}>
      <div><dt><DottedTooltip tip="Interest sets the final spend. Unused USDC returns to you.">
        Est. net repayment</DottedTooltip></dt><dd><Amount raw={funds.debt} asset="USDC" /></dd></div>
      <div><dt>Required funding cap</dt><dd><Amount raw={cap} asset="USDC" /></dd></div>
      <div><dt>Spendable USDC</dt><dd>{funds.spendable === null ? "Unavailable" :
        <Amount raw={funds.spendable} asset="USDC" />}</dd></div>
    </dl>
    <div className={styles.readiness} data-ready={checking ? undefined : funds.ready}
      role={checking || funds.ready ? "status" : "alert"}>
      {checking ? <><DeskIcon name="refresh" />Checking balance</> :
        funds.ready ? <><SettlementCheck />Funding ready</> : <><DeskIcon name="warning" />{reason}</>}
      {funds.ready && <Help label="About funding and signing">
        Funds stay in your wallet until Testnet settlement. Signing replaces your prior response.
        It can’t revoke an earlier spending authorization.
      </Help>}
    </div>
  </div>;
}
