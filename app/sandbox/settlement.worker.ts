import { authorizeEntry } from "@stellar/stellar-sdk";
import { checkCloseTx, verifyDraft, verifySigned } from "../../lib/auth.ts";
import { waitForAccrual } from "../../lib/accrual.ts";
import { assertTestnet, prepareClose, readPosition, snapshot, unchanged, watchOffers } from "../../lib/chain.ts";
import { call, type Prepared, reviewForSigning } from "../../lib/client.ts";
import {
  applyIssues, checkCompetition, checkDrafts, checkRefreshed, checkSignedOffer, inspectOffers, offerIssue, unavailable,
  type Comparison, type OfferIssue,
} from "../../lib/competition.ts";
import { check, NETWORK, type Quote } from "../../lib/terms.ts";
import { txId } from "../../lib/proof.ts";
import { coordinatedCold, runWarm, StartUnavailable } from "./warm.ts";
import { openSandbox } from "./accounts.ts";
import { recheck, submitSettlement, type Choice, type Progress, type Retry } from "./settlement.ts";

// Only the cold worker generates keys. Warm borrowers stay on the server.
function report(data: Progress) { self.postMessage(data); }
type Sandbox = Awaited<ReturnType<typeof openSandbox>>;

async function requestOffers({ run, dealerKeys }: Sandbox) {
  const loan = run.sandboxLoan;
  report({ step: "sign", loan });
  const { quotes: drafts, transient } = await call<{ quotes: Quote[]; transient?: boolean }>("/api/quotes", run);
  checkDrafts(drafts, run);
  report({ step: "sign", loan, quote: drafts[0] });
  const quotes = await Promise.all(drafts.map(async (draft, i) => {
    const entry = await authorizeEntry(verifyDraft(draft), dealerKeys[i], draft.terms.expiryLedger, NETWORK);
    const signedEntry = entry.toXdr("base64");
    verifySigned({ ...draft, signedEntry });
    if (transient) {
      const signedAt = await snapshot(run.borrower, draft.terms.dealer);
      return checkSignedOffer({ ...draft, signedEntry, signedAt, state: "DEALER_SIGNED" }, draft, signedEntry);
    }
    const path = "/api/quotes/" + encodeURIComponent(draft.id);
    const { quote } = await call<{ quote: Quote }>(path, { action: "sign", signedEntry });
    return checkSignedOffer(quote, draft, signedEntry);
  }));
  // The two responses may straddle a ledger. Wait from the later signature.
  const latest = quotes[0].signedAt.ledger >= quotes[1].signedAt.ledger ? quotes[0] : quotes[1];
  const accrued = await waitForAccrual(latest, ledger => report({ step: "wait", loan, quote: latest, ledger }));
  report({ step: "close", loan, quote: latest, ledger: accrued.ledger, accruedDebt: accrued.debt });
  const inspected = await inspectOffers(quotes);
  check(inspected.comparison.ledger >= accrued.ledger && BigInt(inspected.comparison.debt) >= BigInt(accrued.debt),
    "Stale comparison.");
  return { quotes, inspected, transient };
}

// Only for a fresh cold loan when the coordinator could not store its drafts.
// Apply the same guard recording, original dealer enforcement and XDR review.
async function prepareTransient(q: Quote): Promise<Prepared> {
  const [position] = await Promise.all([readPosition(q.terms.borrower, q.terms.dealer), assertTestnet()]);
  const { tx, before, simulationLedger, freshDealer } = await prepareClose(q, position);
  return { quote: { ...q, before, simulationLedger, freshDealer, pendingHash: txId(tx) },
    freshDealer, transaction: tx.toXdr() };
}

type Invalidation = { issues: (OfferIssue | undefined)[] };

// A background read can only remove an offer. No timers can choose a dealer,
// extend an authorization, start a new round or submit an envelope.
function waitForChoice(quotes: Quote[], comparison: Comparison, selected?: string) {
  return new Promise<Choice | Invalidation>(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    function finish(choice: Choice | Invalidation) {
      if (finished) return;
      finished = true;
      self.onmessage = null;
      clearTimeout(timer);
      resolve(choice);
    }
    function schedule() {
      if (finished || comparison.offers.every(o => o.issue)) return;
      timer = setTimeout(async () => {
        const issues = await watchOffers(quotes).catch(() => quotes.map(() => "unavailable" as const));
        if (issues.some((issue, i) => issue && !comparison.offers[i].issue)) return finish({ issues });
        schedule();
      }, 5000);
    }
    self.onmessage = ({ data }: MessageEvent<Choice>) => {
      if (data === "refresh" && comparison.offers.some(o => o.issue)) return finish(data);
      if (typeof data !== "object" || !data) return;
      if ("select" in data && comparison.offers.some(o => o.id === data.select && !o.issue)) finish(data);
      if ("confirm" in data && selected && selected === data.confirm &&
        comparison.offers.some(o => o.id === selected && !o.issue && o.maxFee === data.approvedFee)) finish(data);
    };
    schedule();
  });
}

async function settle() {
  const sandbox = await openSandbox(report, coordinatedCold);
  await call("/api/sandbox", { action: "funded" }).catch(() => {});
  const { run: { borrower, sandboxLoan: loan }, signBorrower } = sandbox;
  for (;;) {
    let { quotes, inspected, transient } = await requestOffers(sandbox);
    let selected: string | undefined;
    for (;;) {
      const { comparison, envelopes, position } = inspected;
      const active = quotes.find(q => q.id === selected);
      const quote = active ? { ...active, before: position.forDealer(active.terms.dealer) } : quotes[0];
      const next = waitForChoice(quotes, comparison, selected);
      report({ step: "review", loan, quote, comparison, selected });
      const choice = await next;
      if (choice === "refresh") break;
      selected = undefined;
      if ("issues" in choice) {
        comparison.offers = applyIssues(comparison.offers, choice.issues);
        continue;
      }
      if ("select" in choice) {
        try {
          inspected = await inspectOffers(quotes, comparison);
          const fresh = inspected.comparison.offers;
          if (!fresh.some((o, i) => o.issue && !comparison.offers[i]) &&
            fresh.some(o => !o.issue && o.id === choice.select)) selected = choice.select;
        } catch (error) {
          comparison.offers = comparison.offers.map(o => unavailable(o, offerIssue(error)));
        }
        continue;
      }

      const offer = comparison.offers.find(o => o.id === choice.confirm);
      const reviewed = envelopes.get(choice.confirm);
      check(active && reviewed && offer && !offer.issue && active.id === choice.confirm &&
        choice.approvedFee === offer.maxFee, "No selected dealer or fee approval.");
      let prepared, tx;
      try {
        // Only the chosen dealer gets a persisted attempt. Refresh the recording
        // and enforce the original signed entry immediately before approval.
        const path = "/api/quotes/" + encodeURIComponent(active.id);
        prepared = transient ? await prepareTransient(active) : await call<Prepared>(path, { action: "prepare" });
        checkCompetition(active, prepared.quote);
        tx = await reviewForSigning(active, prepared);
        const q = prepared.quote;
        check(q.sandbox?.before.loan.txHash === loan && q.before && q.before.ledger >= comparison.ledger &&
          q.simulationLedger && q.simulationLedger >= offer.simulationLedger &&
          BigInt(q.before.debt) >= BigInt(comparison.debt), "Sandbox position changed or the review is stale.");
        unchanged(active.signedAt, q.before);
        checkRefreshed(reviewed, tx, active, offer.maxFee);
      } catch (error) {
        const reason = offerIssue(error);
        const issues = comparison.offers.map(o => o.id === active.id ? reason : undefined);
        comparison.offers = applyIssues(comparison.offers, issues);
        continue;
      }
      // Never return to the comparison after signing. Any ambiguous outcome is
      // tracked exclusively by the original hash in submitSettlement/recheck.
      const signed = await signBorrower(tx, borrower);
      checkCloseTx(signed, active);
      return submitSettlement(signed, prepared.quote, loan, report, transient, choice.approvedFee);
    }
  }
}

self.onmessage = ({ data }: MessageEvent<"run" | "warm" | "resume" | { recheck: Retry }>) => {
  self.onmessage = null;
  const task = typeof data !== "string" ? recheck(data.recheck, report) :
    runWarm(data === "resume", report, waitForChoice, settle);
  void task.catch(error => {
    if (error instanceof StartUnavailable) return report({ step: "failed", reason: error.reason });
    const reason = offerIssue(error);
    report({ step: "failed", reason: reason === "unavailable" ? undefined : reason });
  });
};
