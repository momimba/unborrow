import { hash, xdr } from "@stellar/stellar-sdk";
import { marketFor } from "./market.ts";
import { check, GUARD, NETWORK } from "../terms.ts";
import type { Challenge, Limits } from "./types.ts";

export const requestId = /^[a-f0-9]{48}$/;
export const digest = (text: string) => xdr.encodeBytes(hash(text), "hex");

export type Purpose = "wallet" | "recover" | "decline" | "offer";
export type Ticket = {
  purpose: Purpose; id: string; actor: string; nonce: string; validUntil: number; tag: string; guard?: string;
};
export const TICKET_SECONDS = 90;

// Neither the origin nor the message text comes from an API response.
export function checkTicket(t: Ticket, purpose: Purpose, id: string, who: string, now: number, expectedGuard?: string) {
  // Existing V2 tickets use the implicit V2 domain. No caller-supplied pool is accepted.
  const guard = t.guard === undefined ? GUARD : t.guard;
  check((t.guard === undefined || (purpose !== "wallet" && guard !== GUARD)) &&
    (expectedGuard === undefined || guard === expectedGuard), "Wrong challenge market.");
  marketFor(NETWORK, guard);
  check(t.purpose === purpose && t.actor === who && t.id === id &&
    (purpose === "wallet" ? id === "" : requestId.test(id)) &&
    [t.nonce, t.tag].every(s => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s)) &&
    Number.isSafeInteger(t.validUntil) && t.validUntil > now && t.validUntil <= now + TICKET_SECONDS + 5,
    "Invalid or expired challenge. Start again.");
}

export function actionMessage(origin: string, ticket: Ticket) {
  const { purpose, actor, nonce, validUntil, tag, id } = ticket;
  check(purpose === "wallet" || purpose === "recover" || purpose === "decline", "Not a message action.");
  const title = {
    wallet: "Check wallet compatibility", recover: "Recover exit request", decline: "Decline exit request",
  }[purpose];
  return [
    "Unborrow / " + title + " v1",
    purpose === "wallet" ? "Local message check only. No login, request, transfer or settlement." :
      purpose === "recover" ? "Restore my owner session. No transfer or settlement." :
        "Replace my response with a decline. This cannot revoke an existing authorization.",
    "Origin " + origin,
    "Stellar Testnet / " + NETWORK,
    "Account " + actor,
    ...(purpose === "wallet" ? [] : ["Guard " + (ticket.guard ?? GUARD), "Request " + id]),
    "Sign before " + new Date(validUntil * 1000).toISOString(),
    "Nonce " + nonce, "Challenge " + tag,
  ].join("\n");
}

// Reconstruct on both sides. The snapshot is issued by the server, and the
// borrower uses the exact local inputs. Never sign arbitrary server text.
export function requestMessage(origin: string, challenge: Challenge, limits: Limits) {
  const { id, version, nonce, validUntil, snapshot } = challenge;
  const { repaymentCap, maxPayout, maxFee, expiresAt } = limits;
  const commitment = digest(JSON.stringify([
    "unborrow/exit-request", version, id, snapshot, repaymentCap, maxPayout, maxFee, expiresAt,
  ]));
  return [
    "Unborrow / Create exit request v" + version,
    "Request authentication only. No transfer or settlement.",
    "Origin " + origin,
    "Borrower " + snapshot.borrower,
    "Stellar Testnet / " + snapshot.network,
    "Guard " + snapshot.guard,
    "Request " + id,
    "SHA-256 " + commitment,
    "Request expires " + new Date(expiresAt * 1000).toISOString(),
    "Sign before " + new Date(validUntil * 1000).toISOString(),
    "Nonce " + nonce,
  ].join("\n");
}
