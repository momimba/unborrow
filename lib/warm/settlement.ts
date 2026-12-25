import { Keypair, Transaction } from "@stellar/stellar-sdk";
import { waitForAccrual } from "../accrual.ts";
import { checkCloseTx } from "../auth.ts";
import { server, unchanged } from "../chain.ts";
import { reviewForSigning } from "../client.ts";
import { checkCompetition, checkRefreshed, offerIssue } from "../competition.ts";
import { confirm, prepare } from "../coordinator.ts";
import { txId, verifyEnvelope } from "../proof.ts";
import { checkDebit } from "../sandbox-fee.ts";
import { load } from "../store.ts";
import { check, NETWORK, type Quote } from "../terms.ts";
import { originals } from "./offers.ts";
import { authorize, journal, owned, release, type Identity, type Slot } from "./state.ts";
import type { PoolStore } from "./store.ts";
import { validatePosition } from "./validate.ts";

export type Tracking = {
  kind: "checking" | "rejected"; hash: string; quote: Quote; maxFee: string; submitted?: boolean;
};

// A ledger failure is terminal even if the worker closed before reporting
// it. Read only the original hash. An unavailable or ambiguous record must
// keep the owner on recovery instead of giving it a fresh assignment.
export async function resumable(slot?: Slot, now = Date.now()) {
  if (!slot || ["settled", "rejected", "retired"].includes(slot.phase)) return false;
  if (!slot.attempt) return slot.expires > now;
  const { hash } = slot.attempt;
  const record = await server.getTransaction(hash).catch(() => undefined);
  return record?.txHash !== hash || record.status !== "FAILED";
}

export async function tracking(slot: Slot): Promise<Tracking> {
  const { attempt } = slot;
  check(attempt, "No submitted transaction.");
  const { q } = await load(attempt.quoteId);
  check(q.pendingHash === attempt.hash && q.sandbox?.warm, "Unrecognized transaction.");
  return { kind: slot.phase === "rejected" ? "rejected" : "checking", quote: q,
    hash: attempt.hash, maxFee: attempt.fee };
}

async function signSelected(slot: Slot) {
  const { position, selection } = slot;
  check(position && selection, "Missing selection.");
  const { run, opened } = position;
  const [quotes, live] = await Promise.all([originals(slot), validatePosition(run, opened)]);
  const active = quotes.find(q => q.id === selection.quoteId);
  check(active?.signedAt && active.state === "DEALER_SIGNED" && active.terms.borrower === run.borrower,
    "Wrong selected offer.");
  for (const q of quotes) unchanged(q.signedAt, live.forDealer(q.terms.dealer));
  check(live.observation.ledger < active.terms.expiryLedger, "Quote expired.");
  if (live.observation.ledger <= active.signedAt.ledger ||
    BigInt(live.observation.debt) <= BigInt(active.signedAt.debt)) {
    await waitForAccrual(active, () => {});
  }

  // The coordinator records only the chosen attempt. Check its fresh recording,
  // enforced simulation and final XDR against the exact review held by this session.
  const prepared = await prepare(active.id, false, { quote: active, approvedFee: selection.limit });
  const q = prepared.quote;
  checkCompetition(active, q);
  check(prepared.freshDealer && q.sandbox?.before.loan.txHash === run.sandboxLoan && q.before &&
    q.before.ledger >= selection.ledger && q.simulationLedger && q.simulationLedger >= selection.simulationLedger &&
    BigInt(q.before.debt) >= BigInt(selection.debt), "Sandbox position changed or the review is stale.");
  unchanged(active.signedAt, q.before);
  const tx = await reviewForSigning(active, { ...prepared, freshDealer: prepared.freshDealer });
  checkRefreshed(new Transaction(selection.envelope, NETWORK), tx, active, selection.limit);

  const key = Keypair.fromSecret(position.borrowerKey);
  check(key.publicKey() === run.borrower && tx.source === run.borrower && tx.networkPassphrase === NETWORK,
    "Unexpected Sandbox borrower.");
  tx.sign(key);
  verifyEnvelope(tx, run.borrower);
  checkCloseTx(tx, active);
  check(txId(tx) === q.pendingHash, "Wrong signed transaction.");
  return { tx, quote: q };
}

export async function settle(store: PoolStore, owner: Identity, quoteId: string, selectionId: string, approvedFee: string) {
  const { slot, claimed } = await store.update(s => authorize(s, owner, Date.now(), quoteId, selectionId, approvedFee));
  if (slot.attempt) return tracking(slot);
  if (!claimed) return { kind: "waiting" as const };

  let signed;
  try {
    signed = await signSelected(slot);
  } catch (error) {
    await store.update(s => {
      const current = owned(s, owner, Date.now());
      if (current.phase === "authorizing" && current.selection?.id === selectionId) release(current);
    });
    return { kind: "invalid" as const, issue: offerIssue(error) };
  }

  const { tx, quote } = signed;
  checkDebit(tx, approvedFee);
  const hash = txId(tx);
  // Acknowledged durable journal BEFORE the only possible send. A crash or
  // ambiguous CAS leaves either an unsubmitted review or a hash to reconcile.
  // Never resend an envelope, even after a timeout, refresh or process restart.
  await store.update(s => journal(s, owner, Date.now(), { quoteId, selectionId, hash, fee: tx.fee, approvedFee }));
  const response = await server.sendTransaction(tx).catch(() => undefined);
  const status = response?.hash === hash ? response.status : undefined;
  if (status === "ERROR") {
    await store.update(s => {
      const current = owned(s, owner, Date.now());
      if (current.phase === "broadcast" && current.attempt?.hash === hash) current.phase = "rejected";
    });
  }
  const result: Tracking = { kind: status === "ERROR" ? "rejected" : "checking",
    quote, hash, maxFee: tx.fee, submitted: status === "PENDING" };
  return result;
}

export async function verify(store: PoolStore, owner: Identity, hash: string) {
  const { attempt } = owned((await store.read()).state, owner, Date.now());
  check(attempt && hash === attempt.hash, "No matching settlement.");
  const quote = await confirm(attempt.quoteId, hash);
  check(quote.state === "SETTLED" && quote.proof?.txHash === hash && quote.sandbox?.warm &&
    BigInt(quote.proof.networkFee.debitStroops) <= BigInt(attempt.fee) && BigInt(attempt.fee) <= BigInt(attempt.approvedFee),
    "Unverified Sandbox result.");
  await store.update(s => {
    const current = owned(s, owner, Date.now());
    check(current.attempt?.hash === hash, "Settlement changed.");
    current.phase = "settled";
  });
  return { quote };
}
