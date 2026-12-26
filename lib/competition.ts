import { Transaction } from "@stellar/stellar-sdk";
import { checkCloseTx, verifyDraft, verifySigned } from "./auth.ts";
import { assertTestnet, prepareClose, readPosition, unchanged } from "./chain.ts";
import { quoteHash } from "./codec.ts";
import { collateralAfter } from "./collateral.ts";
import { compareTerms } from "./offer-ranking.ts";
import { checkDebit, FeeIncrease, feeLimit } from "./sandbox-fee.ts";
import {
  CAP, check, checkTerms, ISSUER, LIFETIME, NETWORK, payoff, POOL, type Quote, SANDBOX_PAYOUTS,
  USDC, XLM,
} from "./terms.ts";

export type Participants = { borrower: string; dealers: string[]; recipient: string; sandboxLoan: string };
export type OfferIssue = "expired" | "cancelled" | "cap" | "funds" | "changed" | "unavailable" | "fee";
export type Offer = {
  id: string;
  dealer: string;
  payout: string;
} & ({ issue: OfferIssue } | { issue?: never; tieBreaker: string; remaining: string; maxFee: string; simulationLedger: number });
export type Comparison = {
  offers: Offer[];
  ledger: number;
  debt: string;
  debtShares: string;
  expiryLedger: number;
  cap: string;
};

export function checkDrafts(drafts: Quote[], run: Participants) {
  const { borrower, dealers, recipient, sandboxLoan } = run;
  check(drafts.length === 2 && dealers.length === 2 && new Set([borrower, ...dealers, recipient]).size === 4 &&
    drafts[0].id !== drafts[1].id && drafts[0].terms.nonce !== drafts[1].terms.nonce, "Expected two independent offers.");
  for (const [i, q] of drafts.entries()) {
    const t = q.terms;
    const before = q.sandbox?.before;
    const pair = q.sandbox?.competition;
    const other = drafts[1 - i];
    const ref = q.atDraft;
    checkTerms(t);
    check(q.state === "OPEN" && t.borrower === borrower && t.dealer === dealers[i] &&
      t.cap === String(CAP) && t.payout === String(SANDBOX_PAYOUTS[i]) &&
      t.expiryLedger === q.createdLedger + LIFETIME && pair?.otherId === other.id &&
      pair.otherDealer === dealers[1 - i] && pair.recipient === recipient &&
      pair.otherBalances.usdc === other.atDraft?.dealer.usdc && pair.otherBalances.xlm === other.atDraft?.dealer.xlm,
      "Unexpected Sandbox terms.");
    check(ref && ref.ledger === q.createdLedger && ref.ledger === drafts[0].createdLedger &&
      ref.positionXdr === drafts[0].atDraft?.positionXdr && ref.debtShares === t.debtShares &&
      ref.debt === drafts[0].atDraft?.debt && ref.debt === String(payoff(BigInt(t.debtShares), BigInt(ref.dRate))) &&
      BigInt(ref.debt) <= CAP && ref.borrower.usdc === "0" && BigInt(ref.dealer.usdc) >= CAP &&
      before && before.loan.txHash === sandboxLoan && before.pool === POOL && before.borrower === borrower &&
      before.dealer === dealers[i] && before.debtAsset.contract === USDC && before.debtAsset.issuer === ISSUER &&
      before.collateralAsset.contract === XLM && before.walletUsdc === "0" && before.debtShares === t.debtShares &&
      before.ledger === drafts[0].sandbox?.before.ledger && before.ledger >= ref.ledger &&
      before.accruedDebt === String(payoff(BigInt(t.debtShares), BigInt(before.dRate))) && BigInt(before.accruedDebt) <= CAP &&
      before.payout.requestedXlm === t.payout && before.payout.simulatedXlm === t.payout, "Wrong Sandbox position.");
    verifyDraft(q);
  }
}

export function offerIssue(error: unknown): OfferIssue {
  if (error instanceof FeeIncrease) return "fee";
  const message = error instanceof Error ? error.message : "";
  if (/expir|Contract, #6\)/i.test(message)) return "expired";
  if (/cancelled|Contract, #8\)/i.test(message)) return "cancelled";
  if (/exceeds the signed cap|Contract, #10\)/i.test(message)) return "cap";
  if (/insufficient dealer/i.test(message)) return "funds";
  if (/changed|mismatch|signature|invocation|Contract, #[79]\)/i.test(message)) return "changed";
  return "unavailable";
}

// Keep the Sandbox badge conditional on two comparable, live simulations.
export function bestOffer({ offers, ledger, expiryLedger, debt, debtShares, cap }: Comparison) {
  const [a, b] = offers;
  if (offers.length !== 2 || !a || !b || a.issue || b.issue || a.dealer === b.dealer || a.id === b.id ||
    BigInt(debtShares) <= 0n || BigInt(debt) <= 0n || BigInt(debt) > BigInt(cap) ||
    a.simulationLedger < ledger || b.simulationLedger < ledger ||
    Math.max(ledger, a.simulationLedger, b.simulationLedger) >= expiryLedger) return;
  const order = compareTerms(a, b);
  if (order) return order < 0 ? a.id : b.id;
}

export function unavailable(offer: Offer, issue: OfferIssue): Offer {
  const { id, dealer, payout } = offer;
  return { id, dealer, payout, issue };
}

// Both signatures share an expiry and repayment cap. Simulations can straddle
// the last usable ledger, so a later rejection invalidates the earlier result too.
export function applyIssues(offers: Offer[], issues: (OfferIssue | undefined)[]) {
  const shared = issues.find(issue => issue === "expired" || issue === "cap");
  return offers.map((offer, i) => {
    const issue = shared ?? issues[i];
    return issue ? unavailable(offer, issue) : offer;
  });
}

function verifyAuthorization(q: Quote, draft: Quote, signedEntry: string) {
  check(q.id === draft.id && q.unsignedEntry === draft.unsignedEntry &&
    q.signedEntry === signedEntry && q.signedAt && draft.sandbox && draft.atDraft && q.sandbox &&
    q.sandbox.before.loan.txHash === draft.sandbox.before.loan.txHash &&
    q.signedAt.ledger >= draft.sandbox.before.ledger && q.signedAt.ledger < draft.terms.expiryLedger,
    "Signed quote changed.");
  verifySigned(q);
  unchanged(draft.atDraft, q.signedAt);
  return q.signedAt;
}

export function checkSignedOffer(q: Quote, draft: Quote, signedEntry: string) {
  check(q.state === "DEALER_SIGNED", "Quote is not dealer-signed.");
  const signedAt = verifyAuthorization(q, draft, signedEntry);
  // Keep the worker's original terms, rather than adopting the coordinator's copy.
  return { ...draft, state: "DEALER_SIGNED" as const, signedEntry, signedAt };
}

// A public read might already have marked the pair expired. Preserve that
// terminal state so a refresh can show both unavailable and request a new pair.
export function checkStoredPair(quotes: Quote[], run: Participants) {
  const drafts = quotes.map(q => ({ ...q, state: "OPEN" as const }));
  checkDrafts(drafts, run);
  return quotes.map((q, i) => {
    check(q.sandbox?.warm && q.signedEntry && (q.state === "DEALER_SIGNED" || q.state === "EXPIRED"),
      "Missing original Sandbox authorization.");
    const signedAt = verifyAuthorization(q, drafts[i], q.signedEntry);
    return { ...q, signedAt, signedEntry: q.signedEntry };
  });
}

export function checkCompetition(original: Quote, refreshed: Quote) {
  const pair = original.sandbox?.competition;
  const updated = refreshed.sandbox?.competition;
  check(pair && updated && updated.otherId === pair.otherId && updated.otherDealer === pair.otherDealer &&
    updated.recipient === pair.recipient && updated.otherBalances.usdc === pair.otherBalances.usdc &&
    updated.otherBalances.xlm === pair.otherBalances.xlm && refreshed.unsignedEntry === original.unsignedEntry &&
    refreshed.sandbox?.before.loan.txHash === original.sandbox?.before.loan.txHash, "Sandbox dealer pair changed.");
}

// No borrower signatures or persisted submission attempts in this phase.
// A new RPC recording must match the pinned trees, then the original signed
// entry must actually execute in enforcement mode for each candidate.
export async function inspectOffers(quotes: Quote[], previous?: Comparison,
  validated?: Awaited<ReturnType<typeof readPosition>>) {
  const [a, b] = quotes;
  const position = validated ?? (await Promise.all([
    readPosition(a.terms.borrower, a.terms.dealer, b.terms.dealer), assertTestnet(),
  ]))[0];
  const ref = position.observation;
  check(ref.ledger >= (previous?.ledger ?? 0) && ref.bRate && a.terms.borrower === b.terms.borrower &&
    a.terms.dealer !== b.terms.dealer && a.terms.debtShares === b.terms.debtShares &&
    a.terms.expiryLedger === b.terms.expiryLedger && a.terms.cap === b.terms.cap,
    "The offers are no longer comparable.");
  const bRate = BigInt(ref.bRate);
  const envelopes = new Map<string, Transaction>();
  const offers = await Promise.all(quotes.map(async (q): Promise<Offer> => {
    const { dealer, payout, expiryLedger } = q.terms;
    const terms = { id: q.id, dealer, payout };
    const prior = previous?.offers.find(o => o.id === q.id);
    if (prior?.issue) return prior;
    try {
      check(ref.ledger < expiryLedger, "Quote expired.");
      const { tx, before, simulationLedger } = await prepareClose(q, position, true);
      const envelope = new Transaction(tx.toXdr(), NETWORK);
      checkCloseTx(envelope, q);
      check(envelope.signatures.length === 0, "Unexpected borrower signature.");
      const { remaining } = collateralAfter(BigInt(ref.collateralShares), bRate, BigInt(payout));
      const maxFee = feeLimit(envelope, before.borrower.xlm);
      // Sandbox IDs are random UUIDs. Use the same signed terms digest as Marketplace.
      const tieBreaker = quoteHash(q.terms);
      envelopes.set(q.id, envelope);
      return { ...terms, tieBreaker, remaining, maxFee, simulationLedger };
    } catch (error) {
      return { ...terms, issue: offerIssue(error) };
    }
  }));
  const checked = applyIssues(offers, offers.map(o => o.issue));
  for (const offer of checked) if (offer.issue) envelopes.delete(offer.id);
  const comparison: Comparison = {
    offers: checked, ledger: ref.ledger, debt: ref.debt, debtShares: ref.debtShares,
    cap: a.terms.cap, expiryLedger: a.terms.expiryLedger,
  };
  return { comparison, envelopes, position };
}

// Fees and Soroban resources may refresh. The operation (including the full
// original dealer entry), source, sequence and all preconditions must not.
export function checkRefreshed(reviewed: Transaction, current: Transaction, q: Quote, limit: string) {
  checkCloseTx(reviewed, q);
  checkCloseTx(current, q);
  const a = reviewed.toEnvelope();
  const b = current.toEnvelope();
  check(a.type === "envelopeTypeTx" && b.type === "envelopeTypeTx" &&
    reviewed.signatures.length === 0 && current.signatures.length === 0 &&
    a.value.tx.operations[0].equals(b.value.tx.operations[0]) && a.value.tx.cond.equals(b.value.tx.cond) &&
    reviewed.sequence === current.sequence, "Reviewed settlement changed.");
  checkDebit(reviewed, limit);
  checkDebit(current, limit);
}
