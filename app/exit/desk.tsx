"use client";

import { useEffect, useRef, useState } from "react";
import { account, check } from "../../lib/terms.ts";
import { localVM, matchesPublicInspection, publicRfqMarket, requestMarket } from "../../lib/exit/market.ts";
import { checkReview, COMMIT_GRACE_SECONDS, REVIEW_SECONDS, reviewOf, validateLimits } from "../../lib/exit/limits.ts";
import { requestId } from "../../lib/exit/message.ts";
import type { Challenge, Inspection, Limits, OwnerRequest, Position } from "../../lib/exit/types.ts";
import { ConnectWallet, useWallet, WalletNotice } from "../wallet-ui";
import { AddressField, readClipboardText } from "../address-field";
import { Workspace, type DeskRole } from "../desk-workspace";
import DeskCard from "../desk-raster";
import { emptyForm, LimitForm } from "./form";
import { Intro, Observation } from "./position";
import { PendingLoan, TestLoan, type LoanResult, type OpenedLoan } from "./test-loan";
import { Transaction } from "../links";
import { MyRequest, OwnerSnapshot } from "./request";
import { DealerEntry, RecoverFromLink } from "./recovery";
import { fetchJson, now, RequestError, useElapsed, When } from "./shared";
import styles from "./exit.module.css";

const endpoint = "/api/requests";
const loadOwner = (who: string) =>
  fetchJson<{ request: OwnerRequest | null; pendingUntil?: number; loan?: LoanResult }>(endpoint, undefined, who);
const blocked = {
  "no-debt": "No outstanding debt", unsupported: "Unsupported position", stale: "Position is stale",
  unavailable: "Position unavailable",
};

function Lookup({ busy, who, address, setAddress, inspect, back }: {
  busy: boolean; who: string; address: string; setAddress: (text: string) => void;
  inspect: (address: string) => void; back: () => void;
}) {
  const [pasteError, setPasteError] = useState("");
  let invalid = false;
  try { if (address) account(address); } catch { invalid = true; }
  const hasError = invalid || !!pasteError;
  async function paste() {
    const text = await readClipboardText();
    try {
      // Only a public Stellar address may enter the field via this shortcut.
      setAddress(account(text));
      setPasteError("");
    } catch {
      setAddress("");
      setPasteError(text ? "Enter a valid public Stellar G address." : "Paste the public address directly into the field.");
    }
  }
  return <div className={styles.stack}>
    <div>
      <h3>{who ? "Inspect another address" : "Find your loan"}</h3>
      {!who && <p>Connect your wallet to view your position.</p>}
    </div>
    {!who ? <ConnectWallet busy={busy} focusAfter="desk-title" /> :
      <button type="button" className="button primary wide" disabled={busy} onClick={back}>Use connected wallet</button>}
    <form className={styles.lookup + " " + styles.publicLookup} onSubmit={event => {
      event.preventDefault();
      if (!invalid && address && !busy) inspect(address);
    }}>
      <AddressField id="public-address" label="Public address" value={address} disabled={busy}
        invalid={hasError} describedBy={hasError ? "address-hint" : undefined} paste={paste}
        change={value => { setPasteError(""); setAddress(value); }} />
      <div className={styles.inspect}>
        {hasError && <p id="address-hint" role="alert" className={styles.error}>
          {pasteError || "Enter a valid public Stellar G address."}</p>}
        <button className="button secondary" type="submit" disabled={!address || invalid || busy}>Inspect</button>
      </div>
    </form>
  </div>;
}

export function useMarketDesk(active: boolean, role: DeskRole, setRole: (next: DeskRole) => void) {
  const wallet = useWallet();
  const { who, run, report } = wallet;
  const borrower = active && role === "borrower";
  const [address, setAddress] = useState("");
  const [invitation, setInvitation] = useState("");
  const [loading, setLoading] = useState(!!who);
  const [view, setView] = useState<Inspection>();
  const [opening, setOpening] = useState<LoanResult>();
  const [request, setRequest] = useState<OwnerRequest>();
  const [ownerRevision, setOwnerRevision] = useState(0);
  const [values, setValues] = useState(emptyForm);
  const [readOnly, setReadOnly] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const revision = useRef(0);
  const started = useRef(false);
  const returnToDesk = useRef(false);
  const returnToReview = useRef(false);
  const pendingUntil = useRef(0);
  const stale = useElapsed(view?.position && view.position.asOf + REVIEW_SECONDS);
  const busy = wallet.busy || loading;

  useEffect(() => {
    if (!borrower) {
      returnToDesk.current = returnToReview.current = false;
      return;
    }
    if (!loading && returnToReview.current && request) {
      returnToReview.current = false;
      const heading = document.getElementById("request-action");
      heading?.focus({ preventScroll: true });
      if (heading) reveal(heading);
      return;
    }
    if (loading || !returnToDesk.current) return;
    returnToDesk.current = false;
    const heading = document.getElementById("desk-title");
    heading?.focus({ preventScroll: true });
    if (heading) reveal(heading);
  }, [borrower, loading, request, view]);

  function reveal(heading: HTMLElement) {
    const bounds = heading.getBoundingClientRect();
    if (bounds.top < 64 || bounds.bottom > innerHeight) {
      heading.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
  }

  async function load(address: string, preview: boolean, recover = false, loan?: OpenedLoan) {
    const current = ++revision.current;
    returnToDesk.current = !!loan || (!view && !request && !!document.activeElement?.closest("#quote-desk"));
    setLoading(true);
    setReadOnly(preview);
    setUncertain(false);
    wallet.clear();
    try {
      if (recover && !preview) {
        const owner = await loadOwner(address);
        if (revision.current !== current) return;
        if (owner.loan) {
          setOpening(owner.loan);
          if (owner.loan.status === "pending") {
            setRequest(undefined);
            setView(undefined);
            return;
          }
          if (owner.loan.status === "confirmed") loan = owner.loan;
        } else if (opening?.status === "pending") setOpening(undefined);
        if (owner.request) {
          check(owner.request.borrower === address, "Wrong request owner.");
          pendingUntil.current = 0;
          // A fresh read invalidates pending confirmation and comparison UI
          // even if the request itself is still open.
          setOwnerRevision(current);
          setRequest(owner.request);
          setView(undefined);
          return;
        }
        pendingUntil.current = owner.pendingUntil ?? pendingUntil.current;
        if (now() < pendingUntil.current) {
          setUncertain(true);
          return;
        }
        pendingUntil.current = 0;
      }
      setRequest(undefined);
      const next = await fetchJson<Inspection>("/api/positions", { borrower: address });
      if (revision.current !== current) return;
      check(matchesPublicInspection(next, address), "Wrong position.");
      if (loan) check(next.position && next.position.ledger >= loan.ledger &&
        next.position.debtShares === loan.debtShares && next.position.collateralShares === loan.collateralShares,
        "Refresh to verify the confirmed position.");
      if (view?.borrower !== address || view.position?.guard !== next.position?.guard) setValues(emptyForm);
      setView(next);
    } catch {
      if (revision.current === current) {
        setUncertain(recover);
        setView({ state: "unavailable", borrower: address, reason: "Couldn’t load the latest data. Try again." });
      }
    } finally { if (revision.current === current) setLoading(false); }
  }

  useEffect(() => () => {
    started.current = false;
    revision.current++;
  }, []);

  useEffect(() => {
    if (!borrower || started.current) return;
    // The local VM opens a disposable public position without connecting a wallet.
    const demo = localVM && !who ? new URLSearchParams(location.search).get("inspect") : null;
    if (!who && !demo) return;
    // Let an immediately superseded mount cancel before reading the session.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      started.current = true;
      if (demo) void load(demo, true);
      else void load(who, false, true);
    });
    return () => { active = false; };
  }, [borrower, who]);

  function lookup() {
    revision.current++;
    returnToDesk.current = true;
    wallet.clear();
    setRequest(undefined);
    setView(undefined);
    setOpening(undefined);
    setAddress("");
    setValues(emptyForm);
    setReadOnly(true);
    setUncertain(false);
  }

  async function save(p: Position, limits: Limits) {
    check(!readOnly && p.borrower === who && !stale && requestMarket(p) === publicRfqMarket,
      "Refresh your connected position.");
    const signer = wallet.signing();
    const current = revision.current;
    const review = reviewOf(p);
    report("Checking your position");
    const { challenge } = await fetchJson<{ challenge: Challenge }>(endpoint, { action: "challenge", review, limits });
    const checked = challenge.snapshot;
    const market = requestMarket(checked);
    checkReview(review, checked, now());
    check(challenge.version === 1 && requestId.test(challenge.id) && /^[A-Za-z0-9_-]{43}$/.test(challenge.nonce) &&
      Number.isSafeInteger(challenge.validUntil) && challenge.validUntil <= now() + 95 &&
      requestMarket(p) === market && checked.poolStatus === market.allowedStatus &&
      checked.debtAsset === market.debtAsset && checked.collateralAsset === market.collateralAsset &&
      checked.debtShares === p.debtShares && checked.collateralShares === p.collateralShares &&
      checked.maxApr === p.maxApr && BigInt(validateLimits(checked, limits, now()).retained) >=
        BigInt(validateLimits(p, limits, now()).retained), "Position changed. Refresh and review again.");
    if (revision.current !== current) return;
    report("Sign request");
    const signed = await signer.authenticateRequest(challenge, limits, who);
    if (revision.current !== current || !signer.isCurrent()) return;
    report("Saving your request");
    await mutate({ action: "create", challenge, limits, ...signed }, challenge.id, challenge.validUntil);
  }

  async function mutate(body: object, id: string, validUntil?: number) {
    let saved: OwnerRequest | null;
    try {
      saved = (await fetchJson<{ request: OwnerRequest }>(endpoint, body)).request;
    } catch (error) {
      // A failed HTTP response can follow a successful commit. Read the
      // already-bound cookie, never retry a signature or create a replacement.
      // The first GET can race the original POST. Keep the current cookie
      // through the authentication window and the bounded storage call.
      if (validUntil && (!(error instanceof RequestError) || error.status >= 500)) {
        pendingUntil.current = validUntil + COMMIT_GRACE_SECONDS;
      }
      try { saved = (await loadOwner(who)).request; }
      catch { report(""); setUncertain(true); return; }
      if (!saved && now() < pendingUntil.current) {
        report("");
        setUncertain(true);
        return;
      }
      if (!saved || saved.id !== id || (request && saved.status === "open")) throw error;
    }
    check(saved.borrower === who && saved.id === id, "Couldn’t verify this request.");
    pendingUntil.current = 0;
    returnToDesk.current = true;
    setRequest(saved);
    setView(undefined);
    setValues(emptyForm);
    report("");
  }

  const checking = borrower && !!who && loading && !view && !request && !readOnly;
  const editing = view?.state === "eligible" && !readOnly && view.position?.borrower === who && !uncertain;
  function workspace() {
    if (checking) return <>
      <h3>Close your loan</h3>
      <div className={styles.placeholder} aria-hidden="true" />
    </>;
    if (loading && !view && !request) return <p role="status">Checking position</p>;
    if (uncertain) return <div className={styles.stack}>
      <h3>Check request status</h3>
      <p>{pendingUntil.current > 0 ? <>Confirmation is pending. Refresh to check the original request.
        If it hasn’t appeared by <When seconds={pendingUntil.current} />, refresh again.</> :
        "Refresh before creating a new request."}</p>
      <button className="button primary wide" disabled={busy} onClick={() => load(who, false, true)}>Refresh status</button>
      <button className="text-button" type="button" disabled={busy} onClick={lookup}>Inspect a public address</button>
    </div>;
    if (request) return <MyRequest key={request.id + request.status + ownerRevision} request={request} busy={busy}
      wallet={wallet} update={next => { returnToReview.current = true; setRequest(next); }}
      reload={() => load(who, false, true)}
      restart={() => load(who, false)} cancel={() => run(() => mutate({
        action: "cancel", id: request.id, borrower: who,
      }, request.id))} />;
    if (!view && opening?.status === "pending") return <PendingLoan hash={opening.hash} busy={busy}
      recheck={() => load(who, false, true)} />;
    if (!view) return <Lookup who={who} busy={busy} address={address} setAddress={setAddress} inspect={address => load(address, true)}
      back={() => load(who, false, true)} />;
    const p = view.position;
    if (p && editing) {
      return <LimitForm key={p.guard} position={p} values={values} update={next => { wallet.clear(); setValues(next); }}
        busy={busy} stale={stale} status={loading ? "Refreshing position" : wallet.status}
        error={wallet.error} submit={limits => run(() => save(p, limits))} />;
    }
    return <div className={styles.stack}>
      <h3>{stale ? blocked.stale : view.state === "eligible" ? "Read-only position" : blocked[view.state]}</h3>
      <p>{stale ? "Refresh to see current amounts." : view.reason || (view.state === "no-debt" ?
        "This address has no open debt in Blend V2.1." : "Eligible for an exit request. Only the borrower can set limits.")}</p>
      {view.state === "no-debt" && !readOnly && who && view.borrower === who &&
        view.poolStatus === publicRfqMarket.allowedStatus && !localVM &&
        <TestLoan key={view.ledger} wallet={wallet} busy={busy} opened={loan => {
          setOpening(loan);
          return load(who, false, false, loan);
        }} />}
      {readOnly && !who && view.state === "eligible" && <ConnectWallet busy={busy} focusAfter="desk-title" />}
      {readOnly && who && <button className="button primary wide" disabled={busy}
        onClick={() => load(who, false, true)}>Use connected wallet</button>}
    </div>;
  }

  const scene = checking ? "checking" : uncertain ? "uncertain" : request?.status ?? (view ? (readOnly ? "read" : view.state) : "lookup");
  const entry = (!checking && !request && !view) || role === "dealer";
  if (!active) return null;
  return <Workspace role={role} onRole={setRole} disabled={borrower && busy} scene={role === "dealer" ? "invite" : scene}>
    <div className={styles.columns} data-entry={entry || undefined} data-checking={checking || undefined}
      data-priority={!entry && request && ["reviewing", "pending", "rejected", "settled", "failed"].includes(request.status) || undefined}
      data-paired={!entry && (editing || request && ["open", "reviewing", "settled"].includes(request.status)) || undefined}>
      <DeskCard side="start" bodyClassName={styles.info + " " + (entry ? styles.intro : styles.position)}>
        {checking ? <>
          <h3>Your position</h3>
          <p role="status">Checking position</p>
          <div className={styles.placeholder} aria-hidden="true" />
        </> : role === "dealer" ? <Intro dealer /> : request ? <OwnerSnapshot request={request} /> : view ?
          <Observation view={view} refresh={() => load(view.borrower, readOnly, !readOnly && view.state === "no-debt")} busy={busy || uncertain}
            inspect={uncertain ? undefined : lookup} inspected={readOnly && view.borrower !== who} stale={stale} /> : <Intro />}
        {role === "borrower" && who && view && !request && !readOnly &&
          opening?.status === "confirmed" && <p role="status" className={styles.rows}>Test loan confirmed at ledger {opening.ledger}.
            <Transaction hash={opening.hash} compact /></p>}
        {role === "borrower" && who && view && !request && !readOnly && opening?.status === "failed" &&
          <p role="alert" className={styles.rows}>The loan transaction failed. A network fee may have been charged.
            <Transaction hash={opening.hash} compact /></p>}
        {role === "borrower" && who && view && !request && !readOnly &&
          <RecoverFromLink disabled={busy} restored={owner => {
            revision.current++;
            wallet.clear();
            pendingUntil.current = 0;
            setUncertain(false);
            returnToDesk.current = true;
            setRequest(owner);
            setValues(emptyForm);
            setView(undefined);
          }} />}
      </DeskCard>
      <DeskCard side="end" className="sheet" bodyClassName={styles.panel}>
        {role === "dealer" ? <DealerEntry text={invitation} change={setInvitation} /> : <>
          {workspace()}
          {!editing && <WalletNotice {...wallet} />}
        </>}
      </DeskCard>
    </div>
  </Workspace>;
}
