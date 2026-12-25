import type { Transaction } from "@stellar/stellar-sdk";
import { check, NETWORK, positive, XLM_UNIT, type NetworkFee } from "./terms.ts";

// Stellar's wire fee already includes the refundable resource bid (including
// rent). A potential refund may never be credited toward a user's approval.
export function feeBid(tx: Transaction, minimum?: string) {
  const envelope = tx.toEnvelope();
  check(tx.networkPassphrase === NETWORK && envelope.type === "envelopeTypeTx" &&
    envelope.value.tx.ext.type === "sorobanData", "Expected a Testnet contract transaction.");
  const body = envelope.value.tx;
  const bid = BigInt(body.fee);
  const resource = envelope.value.tx.ext.value.resourceFee;
  check(bid === BigInt(tx.fee) && bid <= 0xffffffffn && resource > 0n && resource < bid &&
    (minimum === undefined || resource >= positive(minimum)), "Inconsistent Sandbox resource fee.");
  return bid;
}

export function feeLimit(tx: Transaction, wallet: string) {
  // Keep the existing 0.01 XLM ceiling for small bid variations between ledgers.
  const cent = XLM_UNIT / 100n;
  const limit = (feeBid(tx) + cent - 1n) / cent * cent;
  check(BigInt(wallet) > limit + 2n * XLM_UNIT, "Insufficient fee balance.");
  return String(limit);
}

export class FeeIncrease extends Error {
  constructor() { super("Fee debit exceeds the approved limit. Review new quotes."); }
}

export function checkDebit(tx: Transaction, approved: string) {
  if (feeBid(tx) > positive(approved)) throw new FeeIncrease();
}

export function sameNetworkFee(a: NetworkFee, b: NetworkFee) {
  return a.payer === b.payer && a.feeBump === b.feeBump && a.stroops === b.stroops &&
    a.debitStroops === b.debitStroops && a.refundStroops === b.refundStroops && a.rentStroops === b.rentStroops;
}
