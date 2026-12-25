import { verifySigned } from "../auth.ts";
import { account, type Quote } from "../terms.ts";
import { issueTicket, validTicket } from "./authentication.ts";
import { conflict, denied, exact, invalid, Rejection } from "./errors.ts";
import { digest, type Ticket } from "./message.ts";
import { authNonce, type MarketNetwork } from "./network.ts";
import { aligned, draft, funding, policy, prepare, type Clock } from "./pricing.ts";
import { checkDraft, MAX_PARTICIPANTS, MAX_RESPONSES, SUBMISSION_ROOM } from "./rules.ts";
import { bookOf, statusOf, type ExitRecord, type Participant, type RequestStore } from "./store.ts";
import type { Draft } from "./types.ts";

type Context = { db: RequestStore; net: MarketNetwork; now: Clock; record: ExitRecord; origin: string };
const member = (r: ExitRecord, who: string) => bookOf(r).participants.find(p => p.dealer === who);
const acknowledgment = (id: string, dealer: string, nonce: string) =>
  digest(JSON.stringify(["exit-response-v1", id, dealer, nonce]));
const binding = (r: ExitRecord, who: string, preview?: Omit<Draft, "ticket">) =>
  JSON.stringify([r.version, r.challengeHash, member(r, who)?.revision ?? 0, preview?.quote, preview?.funding]);

function recordResponse(r: ExitRecord, dealer: string, t: Ticket, previous: number, now: number, offer?: Quote) {
  const book = bookOf(r);
  const old = member(r, dealer);
  if (statusOf(r, now) !== "open" || now >= t.validUntil || now + SUBMISSION_ROOM >= r.limits.expiresAt ||
    previous !== (old?.revision ?? 0)) throw conflict();
  if ((!old && book.participants.length >= MAX_PARTICIPANTS) || previous >= MAX_RESPONSES)
    throw new Rejection(409, "This request has reached its response limit.");
  const nonces = old?.nonces ?? [];
  if (offer) {
    const nonce = String(authNonce(offer));
    if (nonces.includes(nonce) || !offer.signedAt || (old?.offer?.terms.payout === offer.terms.payout &&
      old.offer.terms.expiryLedger >= offer.signedAt.ledger)) throw conflict();
  } else if (old && !old.offer) throw conflict();
  const next: Participant = {
    dealer, revision: previous + 1, offer,
    nonces: offer ? [...nonces, String(authNonce(offer))] : nonces,
  };
  // Up to 18 unguessable acknowledgments survive supersession and closure.
  // They convey neither terms nor the dealer's current participation.
  const acknowledgments = [...(r.acknowledgments ?? []), acknowledgment(r.id, dealer, t.nonce)];
  return { ...r, acknowledgments, book: {
    ...book, revision: book.revision + 1,
    expiresThrough: Math.max(book.expiresThrough, offer?.terms.expiryLedger ?? 0),
    participants: [...book.participants.filter(p => p.dealer !== dealer), next],
  } };
}

export async function dealerAction({ db, net, now, origin, record: r }: Context, body: Record<string, unknown>) {
  const { action } = body;
  let dealer: string;
  try { dealer = account(body.dealer); } catch { throw invalid(); }
  if (dealer === r.snapshot.borrower) throw invalid();
  const { id } = r;
  // A random 256-bit action nonce lets only the original browser check a
  // dropped response. Never disclose a dealer's choice by address alone.
  if (action === "outcome") {
    exact(body, ["action", "dealer", "nonce"]);
    if (typeof body.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.nonce)) throw invalid();
    return { recorded: r.acknowledgments?.includes(acknowledgment(id, dealer, body.nonce)) ?? false };
  }
  if (statusOf(r, now()) !== "open") throw conflict();
  const rules = policy(r, now());
  const end = r.limits.expiresAt - SUBMISSION_ROOM;
  const previous = member(r, dealer)?.revision ?? 0;
  if (action === "inspect" || action === "declineChallenge") {
    exact(body, ["action", "dealer"]);
    const f = await aligned(net, rules, [dealer], [], now, async live => funding(live, rules.request, dealer, now()));
    if (action === "inspect") return f;
    if (!f.ready) throw new Rejection(409, "An eligible dealer with the full cap is required to record a decline.");
    return { ticket: issueTicket(db.sessionKey, origin, "decline", id, dealer, now(), binding(r, dealer), end, r.snapshot.guard) };
  }
  if (action === "preview") {
    exact(body, ["action", "dealer", "payout"]);
    const { payout } = body;
    if (typeof payout !== "string" || !/^[1-9]\d{0,18}$/.test(payout)) throw invalid();
    const preview = await aligned(net, rules, [dealer], [], now,
      live => draft(net, live, rules.request, dealer, payout, now));
    return { ...preview, ticket: issueTicket(db.sessionKey, origin, "offer", id, dealer, now(),
      binding(r, dealer, preview), Math.min(end, preview.funding.asOf + 30), r.snapshot.guard) };
  }

  let ticket: Ticket;
  let offer: Quote | undefined;
  if (action === "offer") {
    exact(body, ["action", "dealer", "draft", "signedEntry"]);
    exact(body.draft, ["ticket", "quote", "funding"]);
    const d = body.draft as Draft;
    if (typeof body.signedEntry !== "string" ||
      !validTicket(db.sessionKey, origin, d.ticket, "offer", id, dealer, now(), binding(r, dealer, d), undefined, r.snapshot.guard)) throw denied();
    ticket = d.ticket;
    try {
      checkDraft(rules.request, d, dealer, d.quote.terms.payout, now());
      offer = { ...d.quote, signedEntry: body.signedEntry, state: "DEALER_SIGNED" };
      verifySigned(offer);
    } catch { throw denied(); }
    const signed = offer;
    const { before } = await aligned(net, rules, [dealer], [signed], now,
      live => prepare(net, live, rules.request, signed, true));
    offer = { ...signed, signedAt: before };
  } else if (action === "decline") {
    exact(body, ["action", "dealer", "ticket", "signature"]);
    if (!validTicket(db.sessionKey, origin, body.ticket, "decline", id, dealer, now(),
      binding(r, dealer), body.signature, r.snapshot.guard)) throw denied();
    ticket = body.ticket;
    const f = await aligned(net, rules, [dealer], [], now, async live => funding(live, rules.request, dealer, now()));
    if (!f.ready) throw conflict();
  } else throw invalid();

  // Other dealers may have committed in parallel. Our own generation and
  // the open phase must still match. No signing, RPC or broadcast in a CAS retry.
  const saved = await db.update(id, row => recordResponse(row, dealer, ticket, previous, now(), offer));
  if (!saved) throw conflict();
  return { recorded: true };
}
