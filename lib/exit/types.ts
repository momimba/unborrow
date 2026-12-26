import type { Balances, NetworkFee, Quote, Terms } from "../terms.ts";
import type { CheckReason } from "./errors.ts";
import type { Ticket } from "./message.ts";

// Time fields are Unix seconds. Asset quantities, shares, indexes and prices
// are exact base-unit strings throughout the browser, API and private record.
export type Market = {
  network: string; guard: string; pool: string; name: string; proofVersion: string;
  collateralAsset: string; debtAsset: string; debtIssuer: string;
};
export type Position = Market & {
  borrower: string; ledger: number; asOf: number; liveUntil: number; positionHash: string;
  poolStatus: number; baseFee: string; configHash?: string;
  collateralShares: string; collateral: string; bRate: string;
  debtShares: string; debt: string; dRate: string; maxApr: string;
  cFactor: string; lFactor: string; xlmPrice: string; usdcPrice: string; priceTime: number;
  healthFactor: string; headroom: string | null; payoutRoom: string;
  walletUsdc: string | null; walletXlm: string;
};
export type Withdrawal = { amount: string; result: "passed" | "blocked" | "estimate" };
export type Inspection = {
  borrower: string; state: "eligible" | "no-debt" | "unsupported" | "stale" | "unavailable";
  reason?: string; ledger?: number; asOf?: number; poolStatus?: number;
  position?: Position; withdrawal?: Withdrawal;
};
export type Discovery = Inspection & { alternatives?: Inspection[] };
export type Limits = {
  maxPayout: string; repaymentCap: string; maxFee: string; expiresAt: number;
};
export type Review = Pick<Position, "network" | "guard" | "borrower" | "positionHash" | "ledger" | "asOf">;
export type Challenge = {
  version: 1; id: string; nonce: string; validUntil: number; snapshot: Position;
};
export type RequestStatus = "open" | "expired" | "cancelled" | "reviewing" | "pending" | "rejected" | "settled" | "failed" | "closed";
export type DealerRequest = Market & Pick<Position,
  "borrower" | "ledger" | "asOf" | "debt" | "debtShares" | "dRate" | "collateral" | "collateralShares" | "bRate"
> & {
  version: 1; id: string; status: RequestStatus; createdAt: number; expiresAt: number; repaymentCap: string;
};
export type OwnerRequest = DealerRequest & Pick<Limits, "maxPayout" | "maxFee"> & {
  retained: string; responses?: number; selection?: Selection; rejection?: CheckReason; settlement?: Settlement;
};

export type Funding = {
  ledger: number; asOf: number; spendable: string | null; ready: boolean;
  debt: string; bRate: string; room: string; expiryLedger: number;
};
export type Draft = { ticket: Ticket; quote: Quote; funding: Funding };
export type Assessment = "eligible" | "over budget" | "waiting for accrual" | "expired" |
  "insufficient funding" | "unavailable" | "declined";
export type OfferView = {
  dealer: string; outcome: Assessment; hash?: string; payout?: string; retained?: string; gross?: string;
  expiryLedger?: number; earliestLedger?: number;
};
export type Comparison = {
  revision: number; ledger: number; asOf: number; debt: string; offers: OfferView[];
};
export type Selection = {
  id: string; terms: Terms; comparison: Comparison; txHash: string; gross: string;
  reviewedAt: number; enabled: boolean; authorizationHash: string; review: number;
};
export type Settlement = {
  txHash: string; ledger: number; quoteHash: string; payout: string; retained: string;
  spent: string; refund: string; networkFee: NetworkFee; balancesVerified: boolean;
  observations: {
    status?: "verified" | "mismatch" | "unavailable"; // Absent on older requests.
    beforeLedger: number; afterLedger: number | null;
    dealers: { address: string; before?: Balances; after?: Balances }[];
  };
};
