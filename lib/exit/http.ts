import { Rejection, VerificationError, conflict, denied, invalid, exact } from "./errors.ts";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { bodyOf, checkOrigin } from "../http.ts";
import { account, check } from "../terms.ts";
import { authenticated, hasSession, issueSession, issueTicket, newSession, owns, recoveryBrowser,
  recoveryToken, session, validTicket } from "./authentication.ts";
import { activeSigner, inspectPosition } from "./discovery.ts";
import { dealerAction } from "./dealer.ts";
import { loanAction, loanCookie, loanNetwork, recoverLoan } from "./loan-service.ts";
import { testnet, type MarketNetwork } from "./network.ts";
import { ownerAction } from "./settlement.ts";
import { checkReview, COMMIT_GRACE_SECONDS, MIN_REMAINING, REVIEW_SECONDS, validateLimits } from "./limits.ts";
import { marketFor, matchesPublicInspection, publicRfqMarket, requestMarket, type BlendMarket } from "./market.ts";
import { requestId } from "./message.ts";
import { forDealer, forOwner, requestStore, statusOf, type ExitRecord } from "./store.ts";
import type { Challenge, Limits, Position, Review } from "./types.ts";

function json(body: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(body, { status, headers });
}

const reviewActions = ["compare", "select", "signing", "reprice", "submit", "reconcile", "evidence"];
const diagnosticActions = [...reviewActions, "inspect", "preview", "offer", "declineChallenge", "decline"];

function rejected(error: Rejection, action: unknown) {
  const step = typeof action === "string" && diagnosticActions.includes(action) ? action : "other";
  const reason = error instanceof VerificationError ? error.reason : "conflict";
  if (error.status === 409 && (process.env.VERCEL_ENV === "preview" ||
    (process.env.VERCEL_ENV === "production" && reason === "rpc_read"))) {
    // Never log a body, a URL, free-form error text, or an arbitrary action.
    console.warn(JSON.stringify({ event: "rfq.check", step, reason, status: 409 }));
  }
  let message = error.message;
  if (error.status === 409 && step === "submit") {
    message = "Check the original transaction hash and request status. Don’t sign or submit again.";
  } else if (step === "signing" && error instanceof VerificationError &&
    ["resource_fee", "resources", "sequence"].includes(error.reason)) {
    message += " Use Recheck selected offer, verify the fee and save the updated hash before signing.";
  }
  return json({ error: message }, error.status);
}
function parseLimits(value: unknown) {
  exact(value, ["maxPayout", "repaymentCap", "maxFee", "expiresAt"]);
  const limits = value as Limits;
  if (![limits.maxPayout, limits.repaymentCap, limits.maxFee].every(n =>
    typeof n === "string" && /^[1-9]\d{0,18}$/.test(n)) || !Number.isSafeInteger(limits.expiresAt)) throw invalid();
  return limits;
}
function borrowerOf(value: unknown) {
  try { return account(value); } catch { throw invalid(); }
}
function checkTerms(review: Review, p: Position, limits: Limits, now: number) {
  try {
    checkReview(review, p, now);
    return validateLimits(p, limits, now);
  } catch (e) {
    throw new Rejection(409, e instanceof Error ? e.message : "Refresh and review your limits.");
  }
}

const dependencies = {
  inspect: inspectPosition, store: requestStore, now: () => Math.floor(Date.now() / 1000),
};

// Limit by platform-provided client, never a caller-selected forwarding header.
// Local previews share one loopback bucket. No per-poll database writes.
export function exitHandlers({ inspect, store, now, signer = activeSigner, net = testnet, loans = loanNetwork }: typeof dependencies & {
  signer?: typeof activeSigner; net?: MarketNetwork; loans?: typeof loanNetwork;
} = dependencies) {
  const counters = new Map<string, { count: number; until: number }>();
  function limit(request: Request, kind: string, maximum: number) {
    const client = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() : "";
    const key = kind + "/" + (client && isIP(client) ? client : "local");
    const time = now();
    const bucket = counters.get(key);
    if (bucket && bucket.until > time) {
      if (++bucket.count > maximum) throw new Rejection(429, "Too many requests. Try again in a minute.");
      return;
    }
    if (counters.size >= 4096) {
      for (const [k, item] of counters) if (item.until <= time) counters.delete(k);
      if (counters.size >= 4096) throw new Rejection(429, "Busy. Try again in a minute.");
    }
    counters.set(key, { count: 1, until: time + 60 });
  }

  async function handle(request: Request, action: (origin: string, body: Record<string, unknown>) => Promise<Response>) {
    let body: Record<string, unknown> = {};
    try {
      try {
        checkOrigin(request);
        check(!["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? ""), "Wrong site.");
      } catch { throw denied(); }
      const origin = (process.env.VERCEL ? "https://" : "http://") + request.headers.get("host");
      if (request.method === "POST") {
        limit(request, "post", 60);
        try { body = await bodyOf(request); } catch { throw invalid(); }
      }
      return await action(origin, body);
    } catch (e) {
      if (e instanceof Rejection) return rejected(e, body.action);
      // Never forward storage, signature, request body or RPC diagnostics.
      return json({ error: "Request service unavailable. Refresh to check the outcome." }, 503);
    }
  }

  async function eligibleForNewRequest(borrower: string, market: BlendMarket) {
    // Check both the initial review and any challenge signed before the change.
    if (market !== publicRfqMarket) throw new Rejection(409, "New requests are only available for Blend V2.1.");
    const view = await inspect(borrower, false, market);
    if (view.state !== "eligible" || !view.position || !matchesPublicInspection(view, borrower))
      throw new Rejection(409, "This position is no longer verified as eligible. Refresh and review it.");
    return view.position;
  }

  function discover(request: Request) {
    return handle(request, async (_, body) => {
      limit(request, "position", 24);
      exact(body, ["borrower"]);
      const who = borrowerOf(body.borrower);
      const view = await inspect(who, true, publicRfqMarket);
      check(matchesPublicInspection(view, who), "Wrong position.");
      return json(view);
    });
  }

  function loan(request: Request) {
    return handle(request, async (origin, body) => {
      limit(request, "loan", body.action === "status" ? 36 : 12);
      const borrower = borrowerOf(body.borrower), recipient = borrowerOf(body.recipient);
      if (borrower === recipient || recipient === publicRfqMarket.debtIssuer) throw invalid();
      const result = await loanAction(body, borrower, recipient, loans, store, now, origin);
      if ("cookie" in result) {
        const { cookie, ...preview } = result;
        return json(preview, 200, cookie);
      }
      return json(result, 200, result.status === "pending" ? undefined : loanCookie(origin, borrower, result.hash));
    });
  }

  function dealer(request: Request, id: string) {
    return handle(request, async (origin, body) => {
      limit(request, "dealer", 90);
      if (!requestId.test(id)) throw new Rejection(404, "Request not found.");
      const db = await store();
      const row = await db?.read(id);
      if (!db || !row) throw new Rejection(404, "Request not found.");
      if (request.method === "GET") return json(forDealer(row.record, now()));
      limit(request, "pricing", 36);
      return json(await dealerAction({ db, net, now, origin, record: row.record }, body));
    });
  }

  // Loopback-only compatibility check. Short-lived process memory, no
  // request store, blockchain calls, owner cookie or transferable access.
  const localKey = randomBytes(32);
  const checks = new Map<string, number>();
  function walletCheck(request: Request) {
    return handle(request, async (origin, body) => {
      if (process.env.VERCEL || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
        throw new Rejection(404, "Unavailable.");
      limit(request, "wallet", 20);
      const who = borrowerOf(body.signer);
      for (const [nonce, end] of checks) if (now() >= end) checks.delete(nonce);
      if (body.action === "challenge") {
        exact(body, ["action", "signer"]);
        if (checks.size >= 256) throw conflict();
        const ticket = issueTicket(localKey, origin, "wallet", "", who, now(), "");
        checks.set(ticket.nonce, ticket.validUntil);
        return json({ ticket });
      }
      exact(body, ["action", "signer", "ticket", "signature"]);
      if (body.action !== "verify" || !validTicket(localKey, origin, body.ticket, "wallet", "", who,
        now(), "", body.signature) || !checks.delete(body.ticket.nonce)) throw denied();
      return json({ verified: true, signer: who });
    });
  }

  function owner(request: Request) {
    return handle(request, async (origin, body) => {
      if (request.method === "GET") {
        limit(request, "owner", 90);
        const borrower = borrowerOf(request.headers.get("x-unborrow-borrower"));
        const loan = await recoverLoan(request, origin, borrower, loans, store, now);
        if (loan) return json({ request: null, loan }, 200,
          loan.status === "pending" ? undefined : loanCookie(origin, borrower, loan.hash));
        if (!hasSession(request, borrower)) return json({ request: null });
        const db = await store();
        if (!db) throw denied();
        const s = session(request, db.sessionKey, origin, borrower, now());
        if (!s) throw denied();
        const row = await db.read(s.id);
        if (!row) {
          // A reload can beat an in-flight create. The cookie conveys only
          // the end of the pending window, never owner data for a missing row.
          const pendingUntil = s.validUntil + COMMIT_GRACE_SECONDS;
          return json({ request: null, pendingUntil: pendingUntil > now() ? pendingUntil : undefined });
        }
        if (!owns(s, row.record, now())) throw denied();
        return json({ request: forOwner(row.record, now()) });
      }

      if (body.action === "recoveryChallenge" || body.action === "recover") {
        limit(request, "recovery", 16);
        const challenge = body.action === "recoveryChallenge";
        exact(body, challenge ? ["action", "id", "signer"] : ["action", "id", "signer", "ticket", "signature"]);
        const { id, ticket, signature } = body;
        const who = borrowerOf(body.signer);
        if (typeof id !== "string" || !requestId.test(id)) throw denied();
        const db = await store();
        const row = await db?.read(id);
        if (!db || !row || row.record.snapshot.borrower !== who) throw denied();
        const binding = (record: ExitRecord, token: string) =>
          JSON.stringify([record.version, record.challengeHash, record.ownerHash, token]);
        if (challenge) {
          const browser = recoveryBrowser(id, origin);
          return json({ ticket: issueTicket(db.sessionKey, origin, "recover", id, who, now(),
            binding(row.record, browser.token), Infinity, row.record.snapshot.guard) }, 200, browser.cookie);
        }
        const token = recoveryToken(request, id);
        if (!token || !validTicket(db.sessionKey, origin, ticket, "recover", id, who, now(),
          binding(row.record, token), signature, row.record.snapshot.guard) || !await signer(who)) throw denied();
        const fresh = newSession(db.sessionKey, origin, who, id, row.record.challengeHash, ticket.validUntil, now());
        const rotated = await db.update(id, record => {
          if (record.snapshot.borrower !== who || !validTicket(db.sessionKey, origin, ticket, "recover", id,
            who, now(), binding(record, token), signature, record.snapshot.guard)) throw denied();
          return { ...record, ownerHash: fresh.ownerHash };
        });
        if (!rotated) throw conflict();
        return json({ request: forOwner(rotated, now()) }, 200, fresh.cookie);
      }

      if (body.action === "challenge") {
        limit(request, "challenge", 8);
        exact(body, ["action", "review", "limits"]);
        exact(body.review, ["network", "guard", "borrower", "ledger", "asOf", "positionHash"]);
        const review = body.review as Review;
        const borrower = borrowerOf(review.borrower);
        const limits = parseLimits(body.limits);
        let market: BlendMarket;
        try { market = marketFor(review.network, review.guard); } catch { throw invalid(); }
        if (!Number.isSafeInteger(review.asOf) || now() - review.asOf > REVIEW_SECONDS) throw conflict();
        const snapshot = await eligibleForNewRequest(borrower, market);
        checkTerms(review, snapshot, limits, now());
        const db = await store(true);
        check(db, "Could not initialize request storage.");
        const prior = session(request, db.sessionKey, origin, borrower, now());
        if (prior) {
          const existing = await db.read(prior.id);
          if (existing && ["open", "reviewing", "pending"].includes(statusOf(existing.record, now()))) throw conflict();
        }
        const challenge: Challenge = {
          version: 1, id: randomBytes(24).toString("hex"), nonce: randomBytes(32).toString("base64url"),
          validUntil: Math.min(now() + 90, limits.expiresAt - MIN_REMAINING), snapshot,
        };
        if (challenge.validUntil <= now()) throw conflict();
        return json({ challenge }, 200, issueSession(db.sessionKey, origin, challenge, limits, now()));
      }

      if (body.action === "create") {
        limit(request, "create", 12);
        exact(body, ["action", "challenge", "limits", "signer", "signature"]);
        exact(body.challenge, ["version", "id", "nonce", "validUntil", "snapshot"]);
        const challenge = body.challenge as Challenge;
        const limits = parseLimits(body.limits);
        const { id, snapshot } = challenge;
        const borrower = borrowerOf(snapshot?.borrower);
        if (!hasSession(request, borrower)) throw denied();
        const db = await store();
        if (!db) throw denied();
        const s = session(request, db.sessionKey, origin, borrower, now());
        if (!s) throw denied();
        try {
          if (!authenticated(s, origin, challenge, limits, body.signer, body.signature, now())) throw denied();
        } catch { throw denied(); }
        if (await db.read(id)) throw conflict();
        // Re-read the signer thresholds, balances, position and rate *after*
        // the prompt. Any competing create is still fenced by create-only CAS.
        const market = requestMarket(snapshot);
        if (snapshot.poolStatus !== market.allowedStatus) throw conflict();
        const current = await eligibleForNewRequest(borrower, market);
        const createdAt = now();
        if (createdAt >= challenge.validUntil || createdAt >= s.until) throw denied();
        const bounds = validateLimits(snapshot, limits, createdAt);
        const checked = checkTerms(snapshot, current, limits, createdAt);
        if (current.debtShares !== snapshot.debtShares || current.collateralShares !== snapshot.collateralShares ||
          BigInt(current.dRate) < BigInt(snapshot.dRate) || current.maxApr !== snapshot.maxApr ||
          current.configHash !== snapshot.configHash ||
          BigInt(checked.projectedRateBound) > BigInt(bounds.projectedRateBound) ||
          BigInt(checked.retained) < BigInt(bounds.retained)) throw conflict();
        const record: ExitRecord = {
          version: 1, id, createdAt, snapshot, limits, ...bounds,
          checked: { ledger: current.ledger, asOf: current.asOf, dRate: current.dRate, debt: current.debt },
          ownerHash: s.ownerHash, challengeHash: s.challengeHash,
        };
        if (!await db.create(record)) throw conflict();
        return json({ request: forOwner(record, now()) }, 201);
      }

      if (body.action === "cancel") {
        limit(request, "cancel", 12);
        exact(body, ["action", "id", "borrower"]);
        const borrower = borrowerOf(body.borrower);
        if (!hasSession(request, borrower)) throw denied();
        const db = await store();
        if (!db) throw denied();
        const s = session(request, db.sessionKey, origin, borrower, now());
        if (!s || s.id !== body.id) throw denied();
        const cancelled = await db.cancel(s.id, record => {
          if (!owns(s, record, now())) throw denied();
          return now();
        });
        if (!cancelled) throw conflict();
        return json({ request: forOwner(cancelled, now()) });
      }
      if (typeof body.action === "string" && reviewActions.includes(body.action)) {
        limit(request, "review", 30);
        const borrower = borrowerOf(body.borrower);
        if (!hasSession(request, borrower)) throw denied();
        const db = await store();
        if (!db) throw denied();
        const s = session(request, db.sessionKey, origin, borrower, now());
        if (!s || s.id !== body.id) throw denied();
        const authorize = (record: ExitRecord) => { if (!owns(s, record, now())) throw denied(); };
        const row = await db.read(s.id);
        if (!row) throw denied();
        authorize(row.record);
        return json(await ownerAction({ db, net, record: row.record, now, authorize }, body));
      }
      throw invalid();
    });
  }
  return { discover, owner, dealer, walletCheck, loan };
}

export const requests = exitHandlers();
