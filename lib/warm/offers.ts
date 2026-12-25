import { randomUUID } from "node:crypto";
import { authorizeEntry, Keypair } from "@stellar/stellar-sdk";
import { waitForAccrual } from "../accrual.ts";
import { verifyDraft } from "../auth.ts";
import { checkSignedOffer, checkStoredPair, inspectOffers, type Comparison } from "../competition.ts";
import { draftPair } from "../sandbox-rfq.ts";
import { insert, load } from "../store.ts";
import { check, NETWORK, type Quote, type Snapshot } from "../terms.ts";
import { owned, publishOffers, retire, select, type Identity, type Position, type Slot } from "./state.ts";
import type { PoolStore } from "./store.ts";
import { validatePosition } from "./validate.ts";

export type Review = {
  kind: "offers"; quotes: Quote[]; comparison: Comparison;
  choice?: { id: string; quoteId: string; before: Snapshot };
};

async function issue(position: Position) {
  const { run, opened, dealerKeys } = position;
  const live = await validatePosition(run, opened);
  const drafts = await draftPair(run, live, opened);
  const entries = await Promise.all(drafts.map(async (q, i) => {
    const key = Keypair.fromSecret(dealerKeys[i]);
    check(q.terms.dealer === key.publicKey(), "Wrong Sandbox dealer.");
    const signed = await authorizeEntry(verifyDraft(q), key, q.terms.expiryLedger, NETWORK);
    return signed.toXdr("base64");
  }));

  // Observe both just-signed entries against the same live ledger. A newly
  // completed job may still be at the opening ledger, in which case wait.
  let current = await validatePosition(run, opened);
  const quotes = drafts.map((draft, i) => checkSignedOffer({
    ...draft, state: "DEALER_SIGNED", signedAt: current.forDealer(draft.terms.dealer), signedEntry: entries[i],
  }, draft, entries[i]));
  if (BigInt(current.observation.debt) <= BigInt(opened.debt) || current.observation.ledger <= opened.ledger) {
    await waitForAccrual(quotes[0], () => {});
    current = await validatePosition(run, opened);
  }

  // No unsigned or partially simulated pair is ever published to the user.
  const [{ comparison }] = await Promise.all([
    inspectOffers(quotes, undefined, current), Promise.all(quotes.map(insert)),
  ]);
  check(comparison.offers.every(offer => !offer.issue), "Both signed offers must be executable.");
  return { kind: "offers" as const, comparison, quotes };
}

export async function publish(store: PoolStore, owner: Identity, slot: Slot, claim: string) {
  check(slot.position && slot.phase === "reserved" && slot.claim?.id === claim, "Wrong quote claim.");
  let result: Review;
  try {
    result = await issue(slot.position);
  } catch {
    // Invalid loan, deposit, quote or unavailable quote storage. Never release
    // this borrower for another visitor, even when no response reached them.
    const retired = await store.update(s => {
      const current = owned(s, owner, Date.now());
      if (current.phase !== "reserved" || current.claim?.id !== claim) return false;
      retire(current);
      return true;
    });
    return retired ? { kind: "cold" as const } : { kind: "waiting" as const };
  }
  // An ambiguous commit is recovered through the owner mapping. Never
  // overwrite or retire an already-published pair on a transport error.
  await store.update(s => publishOffers(s, owner, Date.now(), claim, result.quotes.map(q => q.id)));
  return result;
}

export async function originals(slot: Slot) {
  check(slot.position && slot.offerIds?.length === 2, "Reservation has no offers.");
  const quotes = await Promise.all(slot.offerIds.map(async id => (await load(id)).q));
  const { run, opened } = slot.position;
  check(quotes.every(q => q.sandbox?.warm?.opened.positionXdr === opened.positionXdr), "Offer changed.");
  return checkStoredPair(quotes, run);
}

export async function reviewOffers(store: PoolStore, owner: Identity, slot: Slot, quoteId?: string): Promise<Review> {
  const { position, offerIds } = slot;
  check(position && offerIds && (!quoteId || offerIds.includes(quoteId)) &&
    (slot.phase === "offered" || slot.phase === "selected"), "Invalid Sandbox offer.");
  const [quotes, live] = await Promise.all([originals(slot), validatePosition(position.run, position.opened)]);
  const { comparison, envelopes } = await inspectOffers(quotes, undefined, live);
  const review: Review = { kind: "offers", quotes, comparison };
  if (!quoteId) return review;
  const offer = comparison.offers.find(o => o.id === quoteId);
  const envelope = envelopes.get(quoteId);
  const choice = offer && !offer.issue && envelope ? {
    id: randomUUID(), quoteId, envelope: envelope.toXdr(), limit: offer.maxFee,
    ledger: comparison.ledger, simulationLedger: offer.simulationLedger, debt: comparison.debt,
  } : undefined;
  await store.update(s => select(s, owner, Date.now(), offerIds, choice));
  if (choice && offer) review.choice = { id: choice.id, quoteId, before: live.forDealer(offer.dealer) };
  return review;
}
