import { StrKey } from "@stellar/stellar-sdk";
import type { SandboxProof } from "./sandbox.ts";
import { marketFor, NETWORK } from "./exit/market.ts";

export { NETWORK, POOL, GUARD, GUARD_WASM, POOL_WASM, ISSUER, USDC, XLM, usd } from "./exit/market.ts";
export const RPC_URL = "https://soroban-testnet.stellar.org";
// Pinned Stellar assets both use seven decimals. Blend V2 indexes use twelve.
export const XLM_UNIT = 10n ** 7n;
export const USDC_UNIT = 10n ** 7n;
export const UNIT = XLM_UNIT;
export const RATE = 10n ** 12n;
export const DEPOSIT = 2_000n * XLM_UNIT;
export const SANDBOX_DEPOSIT = 285n * XLM_UNIT;
export const PRINCIPAL = 100n * USDC_UNIT;
export const CAP = 1_005_000_000n;
export const PAYOUT = 2_501_234_567n;
// Fixed Testnet demonstration terms. Both dealers fund the same repayment cap.
export const SANDBOX_PAYOUTS = [PAYOUT + 2n * XLM_UNIT, PAYOUT] as const;
export const LIFETIME = 180;
export const MIN_CLOSES = 5;

export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}

export function account(value: unknown): string {
  check(typeof value === "string" && StrKey.isValidEd25519PublicKey(value),
    "Enter a valid public Stellar G address.");
  return value;
}

export function amount(raw: string | bigint): string {
  const value = BigInt(raw);
  return (value / UNIT).toString() + "." + (value % UNIT).toString().padStart(7, "0");
}

export function positive(raw: unknown): bigint {
  check(typeof raw === "string" && /^[1-9][0-9]{0,38}$/.test(raw)
    && BigInt(raw) < (1n << 127n), "Expected a positive i128 in base units.");
  return BigInt(raw);
}

export function payoff(shares: bigint, dRate: bigint) {
  return (shares * dRate + RATE - 1n) / RATE;
}

// JSON transports i128 amounts and the u64 nonce as exact integer strings.
export type Terms = {
  guard: string;
  pool: string;
  debtAsset: string;
  collateralAsset: string;
  borrower: string;
  dealer: string;
  debtShares: string;
  cap: string;
  payout: string;
  expiryLedger: number;
  nonce: string;
};

export function checkTerms(t: Terms) {
  const m = marketFor(NETWORK, t.guard);
  check(t.pool === m.pool && t.debtAsset === m.debtAsset && t.collateralAsset === m.collateralAsset,
    "Testnet contract or asset mismatch.");
  check(account(t.borrower) !== account(t.dealer), "Use two different Testnet accounts.");
  check(typeof t.nonce === "string" && /^(0|[1-9][0-9]{0,19})$/.test(t.nonce) &&
    BigInt(t.nonce) < (1n << 64n), "Invalid quote nonce.");
  positive(t.debtShares);
  positive(t.cap);
  positive(t.payout);
  check(Number.isSafeInteger(t.expiryLedger) && t.expiryLedger > 0 &&
    t.expiryLedger < 0xffffffff, "Invalid quote expiry.");
}

export type Balances = { xlm: string; usdc: string };
export type Snapshot = {
  ledger: number;
  dRate: string;
  bRate?: string;
  debtShares: string;
  debt: string;
  collateralShares: string;
  positionXdr: string;
  borrower: Balances;
  dealer: Balances;
};
export type Cancellation = {
  txHash: string;
  ledger: number;
  fee: string;
  before: Snapshot;
  after: Snapshot;
};
export type Rejection = {
  error: string;
  ledger: number;
  before: Snapshot;
  after: Snapshot;
};
export type NetworkFee = {
  label: "Network fee";
  payer: string;
  feeBump: boolean;
  stroops: string;
  debitStroops: string;
  refundStroops: string;
  rentStroops?: string;
};
export type Proof = {
  networkFee: NetworkFee;
  quoteHash: string;
  txHash: string;
  ledger: number;
  debtSpent: string;
  refund: string;
  payout: string;
  collateral?: Collateral;
  fee: string;
  after: Snapshot;
};
export type Collateral = {
  bRate: string;
  sharesBefore: string;
  sharesBurned: string;
  sharesLeft: string;
  remaining: string;
};
export type Quote = {
  id: string;
  state: "OPEN" | "DEALER_SIGNED" | "SETTLED" | "CANCELLED" | "EXPIRED";
  terms: Terms;
  createdLedger: number;
  unsignedEntry: string;
  atDraft?: Snapshot;
  signedEntry?: string;
  signedAt?: Snapshot;
  before?: Snapshot;
  simulationLedger?: number;
  freshDealer?: string;
  pendingHash?: string;
  pendingCancelHash?: string;
  cancellation?: Cancellation;
  rejection?: Rejection;
  proof?: Proof;
  sandbox?: SandboxProof;
};

export const earliestReview = (q: Quote, start: Snapshot) => start.ledger + (q.sandbox ? 1 : MIN_CLOSES);

export function verifyAccrual(q: Quote, now: Snapshot, comparisonOnly = false) {
  const signed = q.signedAt;
  check(signed && q.state === "DEALER_SIGNED", "Quote is not dealer-signed.");
  // A prepared loan may already have accrued before the two fresh signatures.
  // Only the read-only comparison can use that earlier verified observation.
  // Final review and settlement still require growth since dealer signing.
  const opened = comparisonOnly && q.sandbox?.warm?.opened;
  if (opened) check(opened.ledger >= q.sandbox!.before.loan.ledger && opened.ledger <= q.createdLedger &&
    signed.ledger >= q.createdLedger && now.ledger >= signed.ledger &&
    opened.positionXdr === signed.positionXdr && signed.positionXdr === now.positionXdr &&
    positive(now.debt) >= positive(signed.debt) && positive(signed.debt) >= positive(opened.debt),
    "Warm position changed since opening.");
  const start = opened || signed;
  check(now.ledger <= q.terms.expiryLedger, "Quote expired.");
  for (const sample of opened ? [opened, signed, now] : [signed, now]) {
    check(sample.debtShares === q.terms.debtShares && sample.borrower.usdc === "0",
      "Borrower debt shares or zero USDC balance changed.");
    check(payoff(positive(sample.debtShares), positive(sample.dRate)) === positive(sample.debt),
      "Debt observation does not match the Blend rate.");
  }
  const first = earliestReview(q, start);
  check(now.ledger >= first, `Wait for ledger ${first}. Current ledger is ${now.ledger}.`);
  check(positive(now.debt) > positive(start.debt), "Accrued debt has not increased yet. Retry after a ledger close.");
  check(positive(now.debt) <= positive(q.terms.cap), "Debt now exceeds the signed cap.");
}
