import type { Transaction } from "@stellar/stellar-sdk";
import { checkSettlement, verifyDraft } from "../auth.ts";
import { quoteHash } from "../codec.ts";
import { txId } from "../proof.ts";
import { feeBid } from "../sandbox-fee.ts";
import { amount, check, checkTerms, LIFETIME, MIN_CLOSES, positive, UNIT, type Terms } from "../terms.ts";
import { requestMarket } from "./market.ts";
import { checkTicket, digest } from "./message.ts";
import { checkFootprint } from "./resources.ts";
import type { DealerRequest, Draft, OwnerRequest, Position, Selection } from "./types.ts";

export const MAX_PARTICIPANTS = 6;
export const MAX_RESPONSES = 3; // initial response plus two replacements per dealer
export const SIGNING_ROOM = MIN_CLOSES + 2;
export const SUBMISSION_ROOM = 8;

// A conservative planning allowance only. The ledger may slow or stop.
// The transaction has a separate, mandatory maxTime on its actual wire body.
export function lastLedger(p: Pick<Position, "ledger" | "asOf" | "liveUntil">, end: number, now: number) {
  const remaining = end - Math.max(now, p.asOf) - SUBMISSION_ROOM;
  return Math.min(p.liveUntil, p.ledger + Math.max(0, Math.min(LIFETIME, Math.floor(remaining / 8))));
}

export function price(payout: string, debt: string) {
  const divisor = positive(debt);
  return amount((positive(payout) * UNIT + divisor / 2n) / divisor);
}

export function matchTerms(r: DealerRequest, terms: Terms, who: string, payout: string) {
  requestMarket(r, "The offer does not match this request.");
  checkTerms(terms);
  check(r.version === 1 && r.borrower === terms.borrower && who === terms.dealer && terms.guard === r.guard && terms.pool === r.pool &&
    terms.collateralAsset === r.collateralAsset && terms.debtAsset === r.debtAsset &&
    r.debtShares === terms.debtShares && r.repaymentCap === terms.cap && terms.payout === payout,
    "The offer does not match this request.");
}

export function checkDraft(r: DealerRequest, draft: Draft, who: string, payout: string, now: number) {
  const { ticket, funding, quote: q } = draft;
  checkTicket(ticket, "offer", r.id, who, now, r.guard);
  matchTerms(r, q.terms, who, payout);
  check(r.status === "open" && ticket.validUntil <= r.expiresAt && funding.ready && funding.spendable &&
    BigInt(funding.spendable) >= positive(r.repaymentCap) && BigInt(funding.room) >= positive(payout) &&
    q.state === "OPEN" && q.id === quoteHash(q.terms) && q.createdLedger === funding.ledger &&
    funding.ledger >= r.ledger && funding.asOf >= r.asOf && funding.asOf <= now + 5 &&
    now - funding.asOf <= 30 && q.terms.expiryLedger === funding.expiryLedger &&
    funding.expiryLedger >= funding.ledger + SIGNING_ROOM &&
    funding.expiryLedger <= lastLedger({ ...funding, liveUntil: 0xffffffff }, r.expiresAt, funding.asOf),
    "Refresh the pricing preview before signing.");
  verifyDraft(q);
}

export function checkBounds(tx: Transaction, terms: Terms, expiresAt: number) {
  // Stellar maxTime is inclusive, maxLedger exclusive. Reject unbounded or
  // differently bounded bodies even if their Soroban invocation is identical.
  check(tx.timeBounds?.minTime === "0" && tx.timeBounds.maxTime === String(expiresAt - 1) &&
    tx.ledgerBounds?.minLedger === 0 && tx.ledgerBounds.maxLedger === terms.expiryLedger + 1,
    "The transaction is outside the approved window.");
}

export function checkSelection(tx: Transaction, r: OwnerRequest, s: Selection, now: number) {
  const chosen = s.comparison.offers.find(o => o.hash === quoteHash(s.terms));
  check(chosen?.outcome === "eligible" && chosen.payout && chosen.gross === s.gross &&
    chosen.expiryLedger === s.terms.expiryLedger && r.status === "reviewing" && s.enabled &&
    positive(chosen.payout) <= positive(r.maxPayout) && positive(s.gross) <= positive(r.maxFee) &&
    now + SUBMISSION_ROOM < r.expiresAt && txId(tx) === s.txHash && feeBid(tx) === BigInt(s.gross),
    "This transaction no longer matches the selected offer and gross fee. Review again.");
  matchTerms(r, s.terms, chosen.dealer, chosen.payout);
  checkBounds(tx, s.terms, r.expiresAt);
  const authorization = checkSettlement(tx, s.terms);
  check(authorization.credentials.type === "sorobanCredentialsAddressV2", "Wrong dealer credentials.");
  checkFootprint(tx, s.terms, authorization.credentials.value.nonce);
  check(digest(authorization.toXdr("base64")) === s.authorizationHash, "Dealer authorization changed.");
}
