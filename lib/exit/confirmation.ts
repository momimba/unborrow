import { rpc, Transaction } from "@stellar/stellar-sdk";
import { quoteHash } from "../codec.ts";
import { decodeReceipt, txId, verifyEnvelope } from "../proof.ts";
import { feeBid } from "../sandbox-fee.ts";
import { check, NETWORK, positive, RATE, verifyAccrual, type Quote } from "../terms.ts";
import { conflict, Rejection } from "./errors.ts";
import { requestMarket } from "./market.ts";
import type { MarketNetwork } from "./network.ts";
import { checkBounds } from "./rules.ts";
import { bookOf, type ExitRecord } from "./store.ts";
import type { Settlement } from "./types.ts";

export function winner(r: ExitRecord) {
  const market = requestMarket(r.snapshot);
  const { selection, participants } = bookOf(r);
  const q = participants.find(p => p.dealer === selection?.terms.dealer)?.offer;
  if (!selection || !q || selection.terms.guard !== market.guard || selection.terms.pool !== market.pool ||
    selection.terms.borrower !== r.snapshot.borrower || q.id !== quoteHash(selection.terms) || q.id !== quoteHash(q.terms)) throw conflict();
  return q;
}

export function otherDealers(r: ExitRecord, q: Quote) {
  return bookOf(r).participants.filter(p => p.offer && p.dealer !== q.terms.dealer).map(p => p.dealer);
}

export async function confirmedExit(r: ExitRecord, net: MarketNetwork) {
  const { pending, selection: s } = bookOf(r);
  if (!pending || !s) throw conflict();
  const q = winner(r);
  const { before, others } = pending;
  verifyAccrual(q, before);
  const record = await net.lookup(s.txHash);
  check(record.txHash === s.txHash, "Wrong transaction.");
  if (record.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return;
  const tx = new Transaction(record.envelopeXdr, NETWORK);
  check(txId(tx) === s.txHash && !record.feeBump && tx.signatures.length === 1 &&
    record.ledger > before.ledger && feeBid(tx) === positive(s.gross), "Unexpected transaction.");
  verifyEnvelope(tx, q.terms.borrower);
  checkBounds(tx, s.terms, r.limits.expiresAt);
  if (record.status === rpc.Api.GetTransactionStatus.FAILED) {
    check(record.resultXdr.result.type !== "txSuccess", "Conflicting transaction outcome.");
    return { failed: true } as const;
  }
  const excluded = otherDealers(r, q);
  const receipt = decodeReceipt(record, q, excluded);
  const { txHash, ledger, quoteHash: hash, debtSpent, payout, refund, networkFee, collateral, rate } = receipt;
  const spent = positive(debtSpent);
  check(hash === q.id && record.createdAt < r.limits.expiresAt && positive(refund) + spent === positive(q.terms.cap) &&
    positive(q.terms.cap) * RATE / positive(rate) > positive(q.terms.debtShares) &&
    spent >= positive(before.debt) && spent > positive(q.signedAt!.debt) &&
    networkFee.payer === q.terms.borrower && positive(networkFee.debitStroops) <= positive(s.gross) &&
    receipt.residualDebt === "0" && receipt.residualShares === "0" &&
    collateral.sharesBefore === before.collateralShares, "Confirmed amounts or expiry mismatch.");
  const dealer = q.terms.dealer;
  const after = await net.after(q.terms.borrower, [dealer, ...excluded], requestMarket(r.snapshot));
  const paid = after.dealers[dealer];
  check(after.ledger >= ledger && after.borrower?.usdc === "0" && after.collateralShares === collateral.sharesLeft &&
    paid && BigInt(before.dealer.usdc) - BigInt(paid.usdc) === spent &&
    BigInt(paid.xlm) - BigInt(before.dealer.xlm) === positive(payout) &&
    BigInt(before.borrower.xlm) - BigInt(after.borrower.xlm) === BigInt(networkFee.stroops),
    "Post-settlement position or wallet observations disagree.");
  // A non-participating wallet may trade independently. Distinguish that
  // observation from the transaction-level exclusion already proved above.
  const balancesVerified = excluded.every(address => {
    const start = others[address], end = after.dealers[address];
    return !!start && !!end && start.xlm === end.xlm && start.usdc === end.usdc;
  });
  const observations = {
    beforeLedger: before.ledger, afterLedger: after.ledger,
    dealers: [dealer, ...excluded].map(address => ({
      address, before: address === dealer ? before.dealer : others[address], after: after.dealers[address],
    })),
  };
  const settlement: Settlement = { txHash, ledger, quoteHash: hash, payout, retained: collateral.remaining,
    spent: debtSpent, refund, networkFee, balancesVerified, observations };
  await net.save(record);
  return { settlement };
}

// Owner-only draft, never published by the server. Independently re-decode
// the finalized record. No rejected identities, budget, outcome or signed XDR.
export async function evidenceDraft(r: ExitRecord, net: MarketNetwork) {
  const { selection, settlement, expiresThrough } = bookOf(r);
  if (!selection || !settlement) throw conflict();
  const checkedLedger = await net.latest();
  if (checkedLedger <= expiresThrough) throw new Rejection(409,
    "Comparison export opens after ledger " + expiresThrough + ". The receipt is already available.");
  const record = await net.lookup(settlement.txHash);
  check(record.status !== rpc.Api.GetTransactionStatus.FAILED && record.txHash === settlement.txHash,
    "Finalized record unavailable.");
  const archived = record.status === rpc.Api.GetTransactionStatus.NOT_FOUND;
  const proof = decodeReceipt(archived ? await net.archived(settlement.txHash) : record);
  const market = requestMarket(r.snapshot);
  check(proof.txHash === settlement.txHash && proof.terms.guard === market.guard && proof.terms.pool === market.pool &&
    proof.terms.borrower === r.snapshot.borrower, "Wrong archived transaction.");
  check(proof.quoteHash === settlement.quoteHash && proof.ledger === settlement.ledger, "Unverified settlement.");
  const { comparison } = selection;
  return {
    version: 1, network: NETWORK, checkedLedger, expiredThrough: expiresThrough,
    onChain: { source: archived ? "Saved archive / verified finalized transaction" :
      "Stellar RPC / verified finalized transaction", transaction: proof.txHash,
      ledger: proof.ledger, guard: proof.terms.guard, pool: proof.terms.pool, dealer: proof.terms.dealer,
      quoteDigest: proof.quoteHash, capUsdc: proof.terms.cap, spentUsdc: proof.debtSpent,
      refundedUsdc: proof.refund, payoutXlm: proof.payout,
      retainedXlm: proof.collateral.remaining, residualDebt: proof.residualDebt, residualShares: proof.residualShares,
      fee: proof.networkFee },
    offChain: { source: "Private desk comparison at review. Digests identify quotes only.",
      disclaimer: "Draft for owner review. No chain proof of competition or independent proof of losing signatures. Amounts are raw base units (7 decimals).",
      ledger: comparison.ledger, observedAt: comparison.asOf,
      quotes: comparison.offers.flatMap(o => o.hash ? [
        { quoteDigest: o.hash, payoutXlm: o.payout, expiryLedger: o.expiryLedger },
      ] : []).sort((a, b) => a.quoteDigest.localeCompare(b.quoteDigest)) },
  };
}
