import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { actionMessage, checkTicket, digest, requestId, requestMessage, TICKET_SECONDS,
  type Ticket, type Purpose } from "./message.ts";
import { marketFor } from "./market.ts";
import { GUARD, NETWORK } from "../terms.ts";
import type { Challenge, Limits } from "./types.ts";
import type { ExitRecord } from "./store.ts";

const SESSION_SECONDS = 3600;
const cookieName = (borrower: string) => "cq_exit_" + digest(borrower).slice(0, 20);
const mac = (key: Buffer, origin: string, borrower: string, body: string) => createHmac("sha256", key)
  .update(JSON.stringify(["exit-auth-v1", origin, borrower, body])).digest("base64url");
const equal = (a: string, b: string) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));

export type Session = {
  id: string; borrower: string; ownerHash: string; challengeHash: string; validUntil: number; until: number;
};
export function hasSession(request: Request, borrower: string) {
  return request.headers.get("cookie")?.split(";").some(pair => pair.trim().startsWith(cookieName(borrower) + "="));
}

// Before signing this cookie only binds the browser and the exact message.
// It confers no owner access until its hash matches an authenticated row.
export function issueSession(key: Buffer, origin: string, challenge: Challenge, limits: Limits, now: number) {
  const { borrower } = challenge.snapshot;
  const challengeHash = digest(requestMessage(origin, challenge, limits));
  return newSession(key, origin, borrower, challenge.id, challengeHash, challenge.validUntil, now).cookie;
}

export function newSession(key: Buffer, origin: string, borrower: string, id: string, challengeHash: string,
  validUntil: number, now: number) {
  const token = randomBytes(32).toString("base64url");
  const body = [id, token, now + SESSION_SECONDS, validUntil, challengeHash].join(".");
  const value = body + "." + mac(key, origin, borrower, body);
  const cookie = cookieName(borrower) + "=" + value + "; Path=/api/requests; HttpOnly; SameSite=Lax; Max-Age=" +
    SESSION_SECONDS + (origin.startsWith("https://") ? "; Secure" : "");
  return { cookie, ownerHash: digest(token) };
}

export function session(request: Request, key: Buffer, origin: string, borrower: string, now: number): Session | undefined {
  const prefix = cookieName(borrower) + "=";
  const matches = request.headers.get("cookie")?.split(";").map(p => p.trim()).filter(p => p.startsWith(prefix));
  if (matches?.length !== 1) return;
  const value = matches[0].slice(prefix.length);
  const fields = value.split(".");
  if (value.length > 230 || fields.length !== 6) return;
  const [id, token, expiry, cutoff, challengeHash, signature] = fields;
  const until = Number(expiry), validUntil = Number(cutoff);
  if (!requestId.test(id) || token.length !== 43 || !Number.isSafeInteger(until) || now >= until ||
    !Number.isSafeInteger(validUntil) || validUntil >= until ||
    !equal(mac(key, origin, borrower, fields.slice(0, 5).join(".")), signature)) return;
  return { id, borrower, ownerHash: digest(token), challengeHash, validUntil, until };
}

export function owns(s: Session, record: ExitRecord, now: number) {
  return now < s.until && s.id === record.id && s.borrower === record.snapshot.borrower &&
    equal(s.ownerHash, record.ownerHash) && equal(s.challengeHash, record.challengeHash);
}

export function authenticated(s: Session, origin: string, challenge: Challenge, limits: Limits,
  signer: unknown, signature: unknown, now: number) {
  if (s.id !== challenge.id || s.borrower !== signer || s.borrower !== challenge.snapshot.borrower ||
    challenge.version !== 1 || !Number.isSafeInteger(challenge.validUntil) || !Number.isSafeInteger(limits.expiresAt) ||
    typeof challenge.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge.nonce) ||
    s.validUntil !== challenge.validUntil || now >= challenge.validUntil || now >= s.until ||
    typeof signature !== "string" || signature.length !== 88) return false;
  const message = requestMessage(origin, challenge, limits);
  return equal(s.challengeHash, digest(message)) && verifyMessage(s.borrower, message, signature);
}

function verifyMessage(actor: string, message: string, signature: unknown) {
  if (typeof signature !== "string" || signature.length !== 88) return false;
  const bytes = Buffer.from(signature, "base64");
  return bytes.length === 64 && bytes.toString("base64") === signature &&
    Keypair.fromPublicKey(actor).verifyMessage(message, bytes);
}

// Authenticate the exact draft or message without writing a challenge row.
// The CAS below each proof changes its binding (owner hash or participant revision).
function tag(key: Buffer, origin: string, t: Omit<Ticket, "tag">, binding: string) {
  return createHmac("sha256", key).update(JSON.stringify([
    "unborrow/actions/v1", NETWORK, t.guard ?? GUARD, origin, t.purpose, t.id, t.actor, t.nonce, t.validUntil, binding,
  ])).digest("base64url");
}

export function issueTicket(key: Buffer, origin: string, purpose: Purpose, id: string, actor: string,
  now: number, binding: string, end = Infinity, guard: string = GUARD): Ticket {
  const market = marketFor(NETWORK, guard);
  const t = { purpose, id, actor, ...(market.guard === GUARD ? {} : { guard: market.guard }), nonce: randomBytes(32).toString("base64url"),
    validUntil: Math.min(now + TICKET_SECONDS, end) };
  return { ...t, tag: tag(key, origin, t, binding) };
}

export function validTicket(key: Buffer, origin: string, value: unknown, purpose: Purpose, id: string,
  actor: string, now: number, binding: string, signature?: unknown, guard: string = GUARD): value is Ticket {
  try {
    const t = value as Ticket;
    checkTicket(t, purpose, id, actor, now, guard);
    return Object.keys(t).length === (guard === GUARD ? 6 : 7) && equal(t.tag, tag(key, origin, t, binding)) &&
      (purpose === "offer" || verifyMessage(actor, actionMessage(origin, t), signature));
  } catch { return false; }
}

// A recovery signature cannot be replayed from another browser, even before
// consumption. This short-lived cookie alone never conveys request access.
const recoveryName = (id: string) => "cq_restore_" + digest(id).slice(0, 20);
export function recoveryBrowser(id: string, origin: string) {
  const token = randomBytes(32).toString("base64url");
  return { token, cookie: recoveryName(id) + "=" + token +
    "; Path=/api/requests; HttpOnly; SameSite=Strict; Max-Age=" + TICKET_SECONDS +
    (origin.startsWith("https://") ? "; Secure" : "") };
}

export function recoveryToken(request: Request, id: string) {
  const prefix = recoveryName(id) + "=";
  const parts = request.headers.get("cookie")?.split(";").map(s => s.trim()).filter(s => s.startsWith(prefix));
  if (parts?.length !== 1) return;
  const token = parts[0].slice(prefix.length);
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) return token;
}
