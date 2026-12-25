"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { verifyDraft, verifySigned } from "../lib/auth.ts";
import { deskClient } from "./desk-client";
import { account, CAP, check, DEPOSIT, LIFETIME, MIN_CLOSES, PAYOUT, PRINCIPAL, UNIT, type Quote } from "../lib/terms.ts";
import { Cancellation, QuoteDetails } from "./controls";
import { AddressField, readClipboardText } from "./address-field";
import DeskCard from "./desk-raster";
import { ConnectWallet, useConnection, useWallet, WalletNotice } from "./wallet-ui";
import { Copy } from "./copy";
import { Transaction } from "./links";
import { ValueId } from "./value-id";
import { Amount, CompactFigures, Quantity } from "./figures";
import { Position, ReviewTerms } from "./position";
import { Accordion, Term } from "./primitives";
import { DeskSection, Workspace, type DeskRole } from "./desk-workspace";
import { useMarketDesk } from "./exit/desk";
import styles from "./home.module.css";

const sameAddress = "Use a different wallet address.";
const invalidAddress = "Enter a valid public Stellar G address.";

function addressError(value: string, who: string) {
  if (!value) return;
  if (value === who) return sameAddress;
  try { account(value); }
  catch { return invalidAddress; }
}

export default function QuoteDesk({ standalone = false }: { standalone?: boolean }) {
  const { revision, who } = useConnection();
  const [role, setRole] = useState<DeskRole>(standalone ? "dealer" : "borrower");
  return <DeskSection standalone={standalone}>
    <Desk key={revision + who} role={role} setRole={setRole} />
  </DeskSection>;
}

function Desk({ role, setRole }: { role: DeskRole; setRole: (role: DeskRole) => void }) {
  const direct = usePathname() === "/quote/direct";
  // The two controls are independent. Only the role is shared. Each mode
  // owns its drafts and wallet operations for the lifetime of this connection.
  const market = useMarketDesk(!direct, role, setRole);
  const quote = useDirectDesk(role, setRole);
  return direct ? quote : market;
}

function useDirectDesk(role: DeskRole, setRole: (role: DeskRole) => void) {
  const { call, openLoan, prepareAccount } = deskClient();
  const wallet = useWallet();
  const { who, busy, run, report } = wallet;
  const [addresses, setAddresses] = useState({ borrower: "", dealer: "" });
  const other = addresses[role];
  const setOther = (value: string) => setAddresses(prev => ({ ...prev, [role]: value }));
  const [badPasteFor, setBadPasteFor] = useState<DeskRole>();
  const [dealerQuote, setQuote] = useState<Quote>();
  const [link, setLink] = useState("");
  const [prepared, setPrepared] = useState("");
  const [borrowerLoan, setLoan] = useState<{ hash: string; borrower: string }>();
  const dealer = role === "dealer";
  const q = dealer ? dealerQuote : undefined;
  const loan = dealer ? undefined : borrowerLoan;
  const counterparty = dealer ? "Borrower" : "Dealer";
  const error = badPasteFor === role ? invalidAddress : addressError(other, who);
  const accountReady = prepared === role + who;
  const signed = q?.state === "DEALER_SIGNED";

  function reset() {
    if (dealer) { setQuote(undefined); setLink(""); }
    else setLoan(undefined);
    setOther("");
    setBadPasteFor(undefined);
    wallet.clear();
  }

  async function draft() {
    const borrower = account(other);
    check(borrower !== who, sameAddress);
    report("Checking position");
    const { quote } = await call<{ quote: Quote }>("/api/quotes", { borrower, dealer: who });
    verifyDraft(quote);
    check(quote.terms.dealer === who && quote.terms.borrower === other &&
      quote.terms.cap === String(CAP) && quote.terms.payout === String(PAYOUT),
      "Draft terms differ from your request.");
    setQuote(quote);
    report("");
  }

  async function sign(quote: Quote) {
    report("Review the quote in your wallet");
    const signedEntry = await wallet.signing().authorizeDealer(quote, who);
    report("Checking authorization");
    const path = "/api/quotes/" + quote.id;
    const { quote: saved } = await call<{ quote: Quote }>(path, { action: "sign", signedEntry });
    verifySigned(saved);
    check(saved.signedEntry === signedEntry && saved.id === quote.id, "The coordinator changed the signed entry.");
    setQuote(saved);
    setLink(location.origin + "/quote/" + quote.id);
    report("");
  }

  const entry = !q && !loan;
  return <Workspace direct role={role} disabled={busy || !!q || !!loan}
    scene={loan ? "loan" : q?.state ?? "draft"} onRole={next => {
      if (next === role) return;
      setBadPasteFor(undefined);
      wallet.clear();
      setRole(next);
    }}>
    <div className={styles.desk} data-entry={entry || undefined} data-quote={q?.state} data-paired={!!who && !loan || undefined}>
      <DeskCard side="start" bodyClassName={styles.intro}>
        <h3>{q ? "Quote terms" : dealer ? "Dealer terms" : "Test loan terms"}</h3>
        {q ? <>
          <Position payout={q.terms.payout} sample={q.signedAt ?? q.atDraft} inactive={!!q.cancellation} />
          <ReviewTerms cap={q.terms.cap} expiry={q.terms.expiryLedger} inactive={!!q.cancellation} />
        </> : <CompactFigures icons><dl className={styles.deskTerms} data-primary="">
          {dealer ? <>
            <div><dt>Dealer payout</dt><dd><Amount raw={PAYOUT} asset="XLM" /></dd></div>
            <div><dt><Term name="Max repay cap" /></dt><dd><Amount raw={CAP} asset="USDC" compact /></dd></div>
            <div><dt>Quote lifetime</dt><dd><Quantity value={LIFETIME} unit="ledgers" /></dd></div>
          </> : <>
            <div><dt>Collateral deposit</dt><dd><Quantity value={(DEPOSIT / UNIT).toLocaleString("en-US")} unit="XLM" /></dd></div>
            <div><dt>Loan to dealer</dt><dd><Amount raw={PRINCIPAL} asset="USDC" compact /></dd></div>
            {!loan && <div><dt>USDC trustline</dt><dd>Zero balance</dd></div>}
          </>}
        </dl></CompactFigures>}
      </DeskCard>
      <DeskCard side="end" className="sheet" bodyClassName={styles.workspace}>
        {!q && !loan && <div className={styles.stack}>
          <h3>{dealer ? "Issue a quote" : "Set up a test loan"}</h3>
          <div>
            <AddressField id="other" label={counterparty + " public address"} value={other} disabled={busy}
              invalid={!!error} describedBy={error ? "other-error" : undefined}
              change={value => { setBadPasteFor(undefined); setOther(value); wallet.clear(); }}
              paste={() => run(async () => {
                const text = await readClipboardText();
                check(text, "Paste the public address directly into the field.");
                // Keep unrelated clipboard contents out of the public address field.
                const invalid = !!addressError(text, "");
                setBadPasteFor(invalid ? role : undefined);
                setOther(invalid ? "" : text);
              })} />
            {error && <p id="other-error" className={styles.fieldError} role="alert">{error}</p>}
          </div>
          {!who && <ConnectWallet busy={busy} focusAfter="other" />}
          {!who && !wallet.error && <p className={styles.hint}>
            No wallet? <Link prefetch={false} href="/sandbox">Try Sandbox</Link>
          </p>}
          {who && <button className="button primary wide" type="button" disabled={busy || !other || !!error} onClick={() => run(async () => {
            if (dealer) await draft();
            else {
              const hash = await openLoan(who, other, report, wallet.signing().signEnvelope);
              // Keep the address paired with the loan if the header account changes.
              setLoan({ hash, borrower: who });
              report("");
            }
          })}><span data-action-label="">{dealer ? "Create quote" : "Open Test Loan"}</span></button>}
          {who && !accountReady && <div className={styles.setup}>
            <button type="button" className="button secondary" disabled={busy} onClick={() => run(async () => {
              await prepareAccount(who, role, report, wallet.signing().signEnvelope);
              setPrepared(role + who);
            })}>Prepare account</button>
            {dealer && <Accordion title="Faucet assets">
              <p>Test XLM and four trustlines for <Quantity value="1,000" unit="USDC" />,{" "}
                <Quantity value="5,000" unit="BLND" />, <Quantity value="0.5" unit="wETH" /> and <Quantity value="0.05" unit="wBTC" />.</p>
            </Accordion>}
          </div>}
        </div>}
        {loan && <div className={styles.stack}>
          <span className="tag verified">Loan confirmed</span>
          <h3>Share your borrower address</h3>
          <div className={styles.share}>
            <ValueId value={loan.borrower} label="borrower address" />
          </div>
          <div><h3>Loan transaction</h3><Transaction hash={loan.hash} compact /></div>
          <button type="button" className="text-button" disabled={busy} onClick={reset}>Back to desk</button>
        </div>}
        {q && <div className={styles.stack + " " + styles.quoteReview}>
          <div>
            <h3>{signed ? "Share the signed quote" : q.cancellation ? "Quote cancelled" : "Review dealer terms"}</h3>
            {signed && q.signedAt && <p>Debt check from <code>L{q.signedAt.ledger + MIN_CLOSES}</code></p>}
          </div>
          <QuoteDetails quote={q}>
            {q.state === "OPEN" && <>
              {!busy && who !== q.terms.dealer && <p>Reconnect the dealer account.</p>}
              <div className={styles.quoteActions}>
                <button type="button" className="button primary" disabled={busy || who !== q.terms.dealer}
                  onClick={() => run(() => sign(q))}>Sign quote</button>
                <button type="button" className="button secondary" disabled={busy}
                  onClick={() => { setQuote(undefined); wallet.clear(); }}>Edit borrower</button>
              </div>
            </>}
            {signed && <div className={styles.quoteActions}>
              <Copy label="Copy quote link" caption="Copy quote link" value={link} variant="primary" />
              <Link className="button secondary" prefetch={false} href={link}>Open quote</Link>
            </div>}
          </QuoteDetails>
          <Cancellation quote={q} wallet={wallet} setQuote={setQuote} />
          {q.state !== "OPEN" && <button type="button" className="text-button" disabled={busy} onClick={reset}>Back to desk</button>}
        </div>}
        <WalletNotice {...wallet} />
      </DeskCard>
    </div>
  </Workspace>;
}
