import {
  applyIssues, checkCompetition, checkStoredPair, unavailable,
  type Comparison, type OfferIssue,
} from "../../lib/competition.ts";
import { browserProvision, call, type Provision } from "../../lib/client.ts";
import { txId } from "../../lib/proof.ts";
import { delay } from "../../lib/retry.ts";
import { check, ISSUER, type Quote } from "../../lib/terms.ts";
import type { Review } from "../../lib/warm/offers.ts";
import type { Tracking } from "../../lib/warm/settlement.ts";
import { trackWarm, type Choice, type Progress } from "./settlement.ts";

type Result = Review | Tracking | { kind: "cold" } | { kind: "waiting" } |
  { kind: "session" } | { kind: "invalid"; issue: OfferIssue };
export class StartUnavailable extends Error {
  reason: "limited" | "quota" | "capacity";
  constructor(reason: "limited" | "quota" | "capacity") {
    super("Sandbox temporarily unavailable.");
    this.reason = reason;
  }
}
type Wait = (quotes: Quote[], comparison: Comparison, selected?: string) =>
  Promise<Choice | { issues: (OfferIssue | undefined)[] }>;

// On exhaustion the existing cold worker still signs and sends its own
// transactions. Serialize its two shared-source faucet sends with other jobs.
export const coordinatedCold: Provision = {
  fund: address => call("/api/sandbox", { action: "fund", address }),
  faucet: address => call("/api/sandbox", { action: "faucet", address }),
  async send(tx, report) {
    if (tx.source === ISSUER) {
      const hash = txId(tx);
      const permission = await call<{ hash: string }>("/api/sandbox", { action: "issuer", hash });
      check(permission.hash === hash, "Issuer transaction changed.");
    }
    return browserProvision.send(tx, report);
  },
};

async function request(action: string, input: object = {}, signal = AbortSignal.timeout(105_000)): Promise<Result> {
  const res = await fetch("/api/sandbox", {
    method: "POST", cache: "no-store", credentials: "same-origin", signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...input }),
  });
  if (res.status === 429) {
    const body = await res.json();
    throw new StartUnavailable(body.kind === "quota" ? "quota" : "limited");
  }
  if (res.status === 503 || res.status === 403) throw new StartUnavailable("capacity");
  check(res.ok, "Sandbox session unavailable.");
  return res.json();
}

// Web Locks only serialize cookie bootstrap across tabs. All reservation and
// signing decisions use the server's durable CAS, including on browsers without locks.
function session() {
  const create = () => request("session");
  return navigator.locks ? navigator.locks.request("cq-sandbox-session", create) : create();
}

async function resolve(result: Result, action: "status" | "resume", input = {}, signal = AbortSignal.timeout(105_000)) {
  for (let n = 0; result.kind === "waiting" && n < 65 && !signal.aborted; n++) {
    await delay(n < 5 ? 500 : 1700);
    result = await request(action, input, signal);
  }
  return result;
}

// A response timeout is not evidence that the server failed to broadcast.
// Only the first POST may sign. Every other request is a bounded status read
// for the same selected quote, selection nonce, signed cookie and fee limit.
export async function confirmOnce(approval: { quoteId: string; selectionId: string; approvedFee: string }) {
  const signal = AbortSignal.timeout(120_000);
  try {
    const result = await request("confirm", approval).catch(() => request("status", approval, signal));
    return await resolve(result, "status", approval, signal);
  } catch { return; }
}

function validate(review: Review, original?: Quote[]) {
  const { quotes, comparison } = review;
  const [first] = quotes;
  const pair = first.sandbox?.competition;
  check(pair && first.sandbox && comparison.offers.length === 2, "Missing competitor.");
  const checked = checkStoredPair(quotes, {
    borrower: first.terms.borrower, dealers: quotes.map(q => q.terms.dealer),
    recipient: pair.recipient, sandboxLoan: first.sandbox.before.loan.txHash,
  });
  for (const [i, quote] of checked.entries()) {
    const offer = comparison.offers[i];
    check(quote.sandbox?.warm && quote.signedEntry && offer.id === quote.id &&
      offer.dealer === quote.terms.dealer && offer.payout === quote.terms.payout &&
      comparison.debtShares === quote.terms.debtShares && comparison.cap === quote.terms.cap &&
      comparison.expiryLedger === quote.terms.expiryLedger, "Wrong warm offer.");
    check(quote.state !== "EXPIRED" || offer.issue === "expired", "Expired offer cannot be selected.");
    check(comparison.ledger >= quote.signedAt.ledger && BigInt(comparison.debt) >= BigInt(quote.signedAt.debt),
      "Stale warm comparison.");
    if (original) {
      checkCompetition(original[i], quote);
      check(quote.id === original[i].id && quote.signedEntry === original[i].signedEntry, "Dealer signature changed.");
    }
  }
  return first.sandbox.before.loan.txHash;
}

export async function runWarm(resume: boolean, report: (p: Progress) => void, wait: Wait,
  cold: () => Promise<void>) {
  if (!resume) {
    const start = await session().catch(() => { throw new StartUnavailable("capacity"); });
    check(start.kind === "session", "Missing Sandbox session.");
  }
  // Recover a lost allocation response only with the same cookie. Resume
  // cannot consume a new slot, even if the original request never arrived.
  let result = await resolve(await request(resume ? "resume" : "reserve").catch(error => {
    if (error instanceof StartUnavailable || resume) throw error;
    return request("resume");
  }), "resume");

  for (;;) {
    if (result.kind === "cold") {
      if (resume) return report({ step: "failed" });
      return cold();
    }
    if (result.kind === "checking" || result.kind === "rejected") return trackWarm(result, report);
    check(result.kind === "offers", "Missing Sandbox offers.");
    const review = result;
    const { quotes, comparison } = review;
    const loan = validate(review);
    const selected = review.choice?.quoteId;
    const selectionId = review.choice?.id;
    const active = quotes.find(q => q.id === selected);
    const quote = active ? { ...active, before: review.choice?.before } : quotes[0];
    const next = wait(quotes, comparison, selected);
    report({ step: "review", loan, quote, comparison, selected });
    const choice = await next;
    delete review.choice;
    if (choice === "refresh") {
      report({ step: "sign", loan });
      result = await resolve(await request("refresh", { ids: quotes.map(q => q.id) })
        .catch(() => request("resume")), "resume");
    } else if ("issues" in choice) {
      comparison.offers = applyIssues(comparison.offers, choice.issues);
    } else if ("select" in choice) {
      try {
        const updated = await request("select", { quoteId: choice.select });
        check(updated.kind === "offers" && updated.comparison.ledger >= comparison.ledger &&
          (!updated.choice || updated.choice.quoteId === choice.select), "Wrong selected offer.");
        validate(updated, quotes);
        result = updated;
      } catch {
        comparison.offers = comparison.offers.map(o => unavailable(o, "unavailable"));
      }
    } else {
      check(active && selected === choice.confirm && selectionId &&
        comparison.offers.some(o => o.id === selected && !o.issue && o.maxFee === choice.approvedFee),
      "No selected offer or fee approval.");
      const close = await confirmOnce({ quoteId: selected, selectionId, approvedFee: choice.approvedFee });
      if (!close || close.kind === "waiting") return report({ step: "failed", reason: "recovery" });
      if (close.kind === "invalid") {
        comparison.offers = applyIssues(comparison.offers, quotes.map(q => q.id === selected ? close.issue : undefined));
        continue;
      }
      check((close.kind === "checking" || close.kind === "rejected") && close.quote.id === active.id &&
        BigInt(close.maxFee) <= BigInt(choice.approvedFee) &&
        close.quote.signedEntry === active.signedEntry, "Wrong Sandbox close.");
      checkCompetition(active, close.quote);
      return trackWarm(close, report);
    }
  }
}
