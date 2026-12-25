import { collateralAfter } from "../collateral.ts";
import { amount, check, payoff, positive, RATE, UNIT } from "../terms.ts";
import { requestMarket, v2 } from "./market.ts";
import type { Limits, Position, Review } from "./types.ts";

export const REVIEW_SECONDS = 120;
// Allow an already authenticated write to finish before starting over.
export const COMMIT_GRACE_SECONDS = 6;
export const MAX_LIFETIME = 30 * 60;
export const MIN_REMAINING = 60;
export const MAX_GROSS_FEE = 0xffffffffn;
const MAX_CLASSIC = (1n << 63n) - 1n;
const ceil = (value: bigint, by: bigint) => (value + by - 1n) / by;

// Form input is decimal text. The wire uses canonical integer strings only.
export function parseAmount(text: string) {
  check(typeof text === "string" && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,7})?$/.test(text),
    "Use a positive amount with up to 7 decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const raw = BigInt(whole) * UNIT + BigInt(fraction.padEnd(7, "0"));
  check(raw > 0n && raw <= MAX_CLASSIC, "Enter a positive amount within the Stellar balance limit.");
  return String(raw);
}

// The equality branch burns all shares but can consume the whole cap. Only
// a strict excess takes Blend's refund branch and preserves the receipt proof.
export function refundRateLimit(cap: bigint, debtShares: bigint) {
  check(cap > 0n && debtShares > 0n, "Missing repayment cap or debt.");
  return cap * RATE / (debtShares + 1n);
}

// V2 uses floor(seconds * 10^12 / year), then two upward roundings.
// Compound at the maximum configured APR every second, rounding up each
// step. This also covers a partial interval since the last reserve write.
// This is a conditional bound, never a promise about a future pool config.
export function rateThrough(dRate: bigint, maxApr: bigint, seconds: number) {
  check(dRate > 0n && maxApr >= 0n && Number.isSafeInteger(seconds) &&
    seconds >= 0 && seconds <= MAX_LIFETIME, "Invalid interest window.");
  const growth = ceil(ceil(RATE, 31_536_000n) * maxApr, UNIT);
  let rate = dRate;
  for (let i = 0; i < seconds; i++) rate += ceil(rate * growth, RATE);
  return rate;
}

export function repaymentWindow(p: Position, expiresAt: number) {
  const rate = rateThrough(positive(p.dRate), positive(p.maxApr), expiresAt - p.asOf);
  const minimum = payoff(positive(p.debtShares) + 1n, rate);
  return { rate, minimum };
}

// A contract transaction must fund both the inclusion bid and a positive
// resource fee. Only the eventual assembled offer can show the full bid.
export function minimumGrossFee(baseFee: string) {
  const base = positive(baseFee), bid = BigInt(v2.inclusionBid);
  return (base > bid ? base : bid) + 1n;
}

export function fitsFee(p: Position, fee: bigint) {
  return fee >= minimumGrossFee(p.baseFee) && fee <= MAX_GROSS_FEE && fee <= BigInt(p.walletXlm);
}

export function validateLimits(p: Position, limits: Limits, now: number) {
  check(requestMarket(p).allowedStatus === p.poolStatus, "Unsupported pool status.");
  const { maxPayout, repaymentCap, maxFee, expiresAt } = limits;
  check(Number.isSafeInteger(expiresAt) && expiresAt >= now + MIN_REMAINING &&
    expiresAt <= now + MAX_LIFETIME && expiresAt > p.asOf && expiresAt - p.asOf <= MAX_LIFETIME,
    "Refresh the position and choose a new expiry.");
  check(p.ledger + (expiresAt - p.asOf) <= p.liveUntil, "A required ledger entry expires too soon.");
  const payout = positive(maxPayout), cap = positive(repaymentCap), fee = positive(maxFee);
  check(payout <= MAX_CLASSIC && cap <= MAX_CLASSIC, "Amount exceeds the Stellar balance limit.");
  check(payout <= BigInt(p.payoutRoom), "Payout exceeds available collateral or pool liquidity.");
  check(fitsFee(p, fee),
    "Fee limit must fit your spendable XLM and the gross transaction fee range.");
  const { rate, minimum } = repaymentWindow(p, expiresAt);
  const limit = refundRateLimit(cap, positive(p.debtShares));
  check(cap > positive(p.debt) && positive(p.dRate) <= limit && rate <= limit,
    "Allow at least " + amount(minimum) + " USDC for interest and the refund through expiry.");
  return {
    retained: collateralAfter(positive(p.collateralShares), positive(p.bRate), payout).remaining,
    maxDebtRate: String(limit), projectedRateBound: String(rate),
  };
}

export function reviewOf(p: Position): Review {
  const { network, guard, borrower, positionHash, ledger, asOf } = p;
  return { network, guard, borrower, positionHash, ledger, asOf };
}

export function checkReview(review: Review, current: Position, now: number) {
  check(Number.isSafeInteger(review.asOf) && Number.isSafeInteger(review.ledger) && review.ledger > 0 &&
    review.ledger <= current.ledger && review.asOf <= current.asOf && now - review.asOf <= REVIEW_SECONDS &&
    now >= current.asOf - 5 && now - current.asOf <= 30, "Position is stale. Refresh and review again.");
  check(review.network === current.network && review.guard === current.guard &&
    review.borrower === current.borrower && review.positionHash === current.positionHash,
    "Position changed. Refresh and review again.");
}
