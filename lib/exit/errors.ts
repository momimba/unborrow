// Only messages defined by the coordinator may cross the HTTP boundary.
export class Rejection extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// Keep RPC bodies, wallet data and signed material out of both responses and logs.
const checks = {
  pool_status: "Pool status changed.",
  submission_disabled: "Submission is disabled.",
  request_window: "Too little time remains on this request.",
  rpc_read: "Couldn’t read Stellar Testnet. Refresh the request status.",
  market_read: "Couldn’t verify the latest market data. Refresh the request status.",
  ledger_changed: "The ledger changed during verification. Refresh the request status.",
  stale_read: "The ledger or price is stale. Refresh the request status.",
  position: "Couldn’t verify the current position. Refresh the request status.",
  repayment_cap: "The repayment cap no longer covers the required refund margin.",
  offer_expired: "The last valid ledger for this offer has closed.",
  offer_window: "Too few ledgers remain on this offer. Check the last valid ledger.",
  over_budget: "The payout or gross fee exceeds your limits or available balance.",
  funding: "Couldn’t verify dealer funding for the full repayment cap.",
  accrual: "Wait for ledger closes and check that the debt has increased.",
  simulation_record: "Couldn’t simulate the close before dealer authorization.",
  simulation_enforce: "Couldn’t verify the close with dealer authorization.",
  sequence: "The transaction sequence changed.",
  fee_balance: "Insufficient spendable XLM for the network fee.",
  resource_fee: "Resource requirements changed. The approved fee is too low.",
  resources: "Resource requirements changed. The approved transaction needs a new review.",
  verification: "Couldn’t verify the offer. Refresh the request status.",
};
export type CheckReason = keyof typeof checks;
export function rejectionReason(reason?: CheckReason) {
  return reason && Object.hasOwn(checks, reason) ? checks[reason] : "Final verification failed.";
}

export class VerificationError extends Rejection {
  readonly reason: CheckReason;
  constructor(reason: CheckReason) {
    super(409, checks[reason]);
    this.reason = reason;
  }
}

export function requireCheck(ok: unknown, reason: CheckReason): asserts ok {
  if (!ok) throw new VerificationError(reason);
}

export const denied = () => new Rejection(403, "Request authentication failed. Review and try again.");
export const conflict = () => new Rejection(409, "Request changed or already processed. Refresh its status.");
export const invalid = () => new Rejection(400, "Invalid request. Check the address and limits.");
export function exact(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) throw invalid();
}
