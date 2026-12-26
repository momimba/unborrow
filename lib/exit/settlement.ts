import { randomBytes } from "node:crypto";
import { Keypair, Transaction } from "@stellar/stellar-sdk";
import { txId, verifyEnvelope } from "../proof.ts";
import { check, NETWORK, type Balances } from "../terms.ts";
import { compare } from "./comparison.ts";
import { confirmedExit, evidenceDraft, otherDealers, winner } from "./confirmation.ts";
import { type CheckReason, conflict, denied, exact, invalid, Rejection, VerificationError } from "./errors.ts";
import { digest } from "./message.ts";
import { requestMarket, v21 } from "./market.ts";
import { testnet, type MarketNetwork } from "./network.ts";
import { aligned, policy, recheck, type Clock } from "./pricing.ts";
import { checkSelection, SUBMISSION_ROOM } from "./rules.ts";
import { bookOf, forOwner, statusOf, type ExitRecord, type RequestStore } from "./store.ts";
import type { Selection, Settlement } from "./types.ts";

type Context = {
  db: RequestStore; net: MarketNetwork; now: Clock; record: ExitRecord;
  authorize: (r: ExitRecord) => void;
};
const base = ["action", "id", "borrower"];
const attempt = [...base, "attempt", "txHash"];
const identity = () => randomBytes(24).toString("hex");
const present = (r: ExitRecord, now: Clock) => ({ request: forOwner(r, now()) });

async function latest(ctx: Context) {
  const row = await ctx.db.read(ctx.record.id);
  if (!row) throw conflict();
  ctx.authorize(row.record);
  return row.record;
}

function sameReview(r: ExitRecord, expected: Selection, now: Clock) {
  const book = bookOf(r);
  if (statusOf(r, now()) !== "reviewing" || book.selection?.id !== expected.id ||
    book.selection.review !== expected.review || book.selection.txHash !== expected.txHash ||
    now() + SUBMISSION_ROOM >= r.limits.expiresAt) throw conflict();
}

async function select(ctx: Context, body: Record<string, unknown>, prior?: Selection) {
  const { db, net, now, record: r, authorize } = ctx;
  const book = bookOf(r);
  const hash = prior ? winner(r).id : body.hash;
  if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw invalid();
  if (prior) {
    sameReview(r, prior, now);
    if (prior.review >= 4) throw new Rejection(409, "Review limit reached. Cancel and check your position.");
  } else if (statusOf(r, now()) !== "open" || body.revision !== book.revision) throw conflict();
  const { comparison, chosen, failure } = await compare(r, net, now, hash);
  if (failure) throw new VerificationError(failure);
  if (!chosen?.tx || !chosen.view.gross || !chosen.quote?.signedEntry) throw new Rejection(409,
    "This offer is no longer executable within your limits. Refresh the comparison.");
  const selection: Selection = {
    id: prior?.id ?? identity(), review: (prior?.review ?? 0) + 1,
    terms: chosen.quote.terms, comparison, gross: chosen.view.gross, txHash: txId(chosen.tx),
    authorizationHash: digest(chosen.quote.signedEntry), reviewedAt: now(), enabled: net.enabled(),
  };
  if (prior?.txHash === selection.txHash && prior.enabled === selection.enabled) return present(await latest(ctx), now);
  const envelope = chosen.tx.toXdr();
  const saved = await db.update(r.id, current => {
    authorize(current);
    if (prior) sameReview(current, prior, now);
    else if (statusOf(current, now()) !== "open") throw conflict();
    if (bookOf(current).revision !== comparison.revision || now() + SUBMISSION_ROOM >= current.limits.expiresAt ||
      now() - comparison.asOf > 30) throw conflict();
    return { ...current, book: { ...bookOf(current), revision: comparison.revision + 1, selection, envelope } };
  });
  if (!saved) throw conflict();
  return present(saved, now);
}

async function preflight(ctx: Context, s: Selection) {
  const { net, record: r, now } = ctx;
  sameReview(r, s, now);
  if (!net.enabled() || !s.enabled) throw new Rejection(409, "Live settlement is disabled on this preview.");
  const book = bookOf(r);
  if (!book.envelope) throw conflict();
  const q = winner(r), excluded = otherDealers(r, q);
  const rules = policy(r, now());
  const tx = new Transaction(book.envelope, NETWORK);
  return aligned(net, rules, [q.terms.dealer, ...excluded], [q], now, async live => {
    try { checkSelection(tx, forOwner(r, now()), s, now()); } catch { throw conflict(); }
    const before = await recheck(net, live, rules.request, q, tx);
    const others: Record<string, Balances> = {};
    for (const who of excluded) {
      const account = live.accounts[who];
      if (account?.balances) others[who] = account.balances;
    }
    return { before, others, envelope: tx.toXdr(), asOf: live.position.asOf };
  });
}

async function reconcile(ctx: Context) {
  const { record: r, net, now } = ctx;
  const b = bookOf(r);
  if (b.settlement || b.failed || b.rejection) return present(r, now);
  if (!b.pending || !b.selection) throw conflict();
  const finalized = await confirmedExit(r, net);
  if (!finalized) return present(r, now);
  if (finalized.failed) return finish(ctx, finalized);
  return finish(ctx, { settlement: finalized.settlement }, finalized.observe);
}

// Only the matching claim may be closed. Preserve the reviewed hash, never
// the signed envelope, pending observations or executable dealer entries.
async function finish(ctx: Context, outcome: { rejection: CheckReason } | { failed: true } | { settlement: Settlement },
  observe?: () => Promise<Settlement["observations"] | undefined>) {
  const { record: r, db, now, authorize } = ctx;
  const b = bookOf(r);
  if (!b.pending || !b.selection) throw conflict();
  const saved = await db.update(r.id, current => {
    authorize(current);
    const book = bookOf(current);
    if (book.pending?.claim !== b.pending?.claim || book.selection?.id !== b.selection?.id ||
      book.selection?.txHash !== b.selection?.txHash || statusOf(current, now()) !== "pending") return;
    return { ...current, book: { revision: book.revision + 1, participants: [], expiresThrough: book.expiresThrough,
      selection: book.selection, ...outcome } };
  });
  if (!saved) return present(await latest(ctx), now);

  // A reload during the balance read must already see a durable settlement.
  // Only attach observations to this exact close, never replace its amounts.
  const observations = await observe?.();
  if (!observations) return present(saved, now);
  try {
    const updated = await db.update(r.id, current => {
      authorize(current);
      const book = bookOf(current);
      if (!book.settlement || book.settlement.txHash !== b.selection?.txHash ||
        book.selection?.id !== b.selection?.id || book.revision !== saved.book?.revision) return;
      const settlement = { ...book.settlement, observations, balancesVerified: observations.status === "verified" };
      return { ...current, book: { ...book, revision: book.revision + 1, settlement } };
    });
    return present(updated ?? saved, now);
  } catch (error) {
    if (error instanceof Rejection) throw error;
    return present(saved, now);
  }
}

function signedEnvelope(encoded: unknown, s: Selection) {
  try {
    check(typeof encoded === "string" && encoded.length < 11500, "Invalid envelope.");
    const tx = new Transaction(encoded, NETWORK);
    const signer = Keypair.fromPublicKey(s.terms.borrower);
    check(tx.toXdr() === encoded && txId(tx) === s.txHash && tx.signatures.length === 1 &&
      Buffer.from(tx.signatures[0].hint.toBytes()).equals(Buffer.from(signer.signatureHint())), "Wrong envelope.");
    verifyEnvelope(tx, s.terms.borrower);
    return tx;
  } catch { throw denied(); }
}

async function submit(ctx: Context, s: Selection, encoded: unknown) {
  const { db, net, now, record: r, authorize } = ctx;
  const tx = signedEnvelope(encoded, s);
  const { before, others, asOf } = await preflight(ctx, s);
  const claim = identity();
  let pending: ExitRecord | undefined;
  try {
    pending = await db.update(r.id, current => {
      authorize(current);
      sameReview(current, s, now);
      const book = bookOf(current);
      if (now() - asOf > 30 || book.revision !== bookOf(r).revision) throw conflict();
      return { ...current, book: { ...book, revision: book.revision + 1, envelope: undefined,
        pending: { before, others, claim, submittedAt: now() } } };
    });
  } catch (e) {
    if (e instanceof Rejection) throw e;
    // Only this invocation knows its fresh claim. A lost CAS reply can
    // be checked before its one send. A restarted process can only reconcile.
    const current = await latest(ctx);
    if (current.book?.pending?.claim !== claim) throw conflict();
    pending = current;
  }
  if (!pending) throw conflict();
  const next = { ...ctx, record: pending };
  function checkWindow() {
    if (now() + SUBMISSION_ROOM >= r.limits.expiresAt) throw new VerificationError("request_window");
    if (now() - asOf > 30) throw new VerificationError("stale_read");
    if (!net.enabled()) throw new VerificationError("submission_disabled");
  }

  // This invocation owns the claim and has not called send. Persistence can
  // cross a ledger close. Guard does not check pool status at inclusion.
  try {
    checkWindow();
    if (requestMarket(pending.snapshot) === v21) {
      const fresh = await preflight(ctx, s);
      if (fresh.before.ledger < before.ledger) throw new VerificationError("stale_read");
      checkWindow();
    }
  } catch (error) {
    return finish(next, { rejection: error instanceof VerificationError ? error.reason : "verification" });
  }

  // Once send is called, even a synchronous error is ambiguous. A restart
  // or another submit can only reconcile the original durable hash.
  // Only the pinned adapter can prove refusal before the RPC boundary.
  let dispatched = net !== testnet;
  try { await net.send(tx, forOwner(r, now()), () => { dispatched = true; }); }
  catch {
    if (!dispatched) return finish(next, { rejection: net.enabled() ? "verification" : "submission_disabled" });
  }
  try { return await reconcile(next); }
  catch { return present(await latest(next), now); }
}

export async function ownerAction(ctx: Context, body: Record<string, unknown>) {
  const { record: r, net, now } = ctx;
  const b = bookOf(r), s = b.selection;
  const { action } = body;
  if (action === "compare") {
    exact(body, base);
    if (statusOf(r, now()) !== "open") throw conflict();
    const { comparison } = await compare(r, net, now);
    const current = await latest(ctx);
    if (bookOf(current).revision !== comparison.revision || statusOf(current, now()) !== "open") throw conflict();
    return { comparison };
  }
  if (action === "select") {
    exact(body, [...base, "revision", "hash"]);
    return select(ctx, body);
  }
  if (action === "evidence") {
    exact(body, [...base, "reviewed"]);
    if (body.reviewed !== true) throw invalid();
    const artifact = await evidenceDraft(r, net);
    await latest(ctx);
    return { artifact };
  }
  if (!["reprice", "signing", "submit", "reconcile"].includes(String(action))) throw invalid();
  exact(body, action === "submit" ? [...attempt, "envelope"] : attempt);
  if (!s || s.id !== body.attempt || s.txHash !== body.txHash) throw conflict();
  if (action === "reconcile") return reconcile(ctx);
  if (action === "reprice") return select(ctx, body, s);
  if (action === "submit") {
    if (b.pending || b.settlement || b.failed || b.rejection) return present(r, now);
    return submit(ctx, s, body.envelope);
  }
  if (action !== "signing") throw invalid();
  const { envelope } = await preflight(ctx, s);
  sameReview(await latest(ctx), s, now);
  return { envelope };
}
