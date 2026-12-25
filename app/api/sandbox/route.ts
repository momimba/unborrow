import { randomUUID } from "node:crypto";
import { after } from "next/server.js";
import { bodyOf, checkOrigin } from "../../../lib/http.ts";
import { account, check } from "../../../lib/terms.ts";
import { setup } from "../../../lib/funding.ts";
import { publish, reviewOffers } from "../../../lib/warm/offers.ts";
import { coldFaucet, reconcileIssuer, replenishOne } from "../../../lib/warm/replenish.ts";
import { clientTag, enabled, identity, newCookie } from "../../../lib/warm/session.ts";
import { resumable, settle, tracking, verify } from "../../../lib/warm/settlement.ts";
import { assigned, claimAccount, coldProviderTicket, coldTicket, commitIssuer, owned, refresh, reserve, type Identity } from "../../../lib/warm/state.ts";
import { poolStore, type PoolStore } from "../../../lib/warm/store.ts";

export const runtime = "nodejs";
export const maxDuration = 180;

function json(value: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(value, { status, headers });
}
const unavailable = () => json({ kind: "unavailable" }, 503);
const denied = () => json({ error: "Sandbox request rejected." }, 403);

function capacity(kind: ReturnType<typeof coldTicket>) {
  return json({ kind }, kind === "cold" ? 200 : 429);
}

async function fallback(store: PoolStore, owner: Identity, client: string) {
  return capacity(await store.update(s => coldTicket(s, owner, client, Date.now())));
}

function refill(store: PoolStore) {
  if (process.env.SANDBOX_POOL_AFTER !== "1") return;
  // Opt in only on hosts with a working Next.js after()/waitUntil lifetime.
  // One attempt per response. The durable lease and budget are authoritative.
  after(async () => { await replenishOne(store).catch(() => {}); });
}

// Loading /sandbox can only discover an existing reservation. No cookie
// creation, slot allocation, quote issuance or funding on a page view.
export async function GET(request: Request) {
  try {
    checkOrigin(request);
    const owner = enabled() && identity(request);
    if (!owner) return json({ resume: false });
    const { state } = await (await poolStore()).read();
    return json({ resume: await resumable(assigned(state, owner, Date.now())) });
  } catch {
    return json({ resume: false });
  }
}

async function start(owner?: Identity) {
  // The token must have made a round trip before any reservation is possible.
  // Rotate a completed session only on an explicit new Run, never on a retry.
  try {
    const { state } = await (await poolStore()).read();
    const slot = owner && assigned(state, owner, Date.now());
    const priorCold = state.cold?.find(t => t.session === owner?.session);
    const reuse = owner && (priorCold ? !priorCold.done && priorCold.until > Date.now() &&
      !priorCold.accounts.length : !slot || await resumable(slot));
    return json({ kind: "session" }, 200, reuse ? undefined : newCookie());
  } catch {
    return unavailable();
  }
}

async function reservation(store: PoolStore, owner: Identity, client: string, resume: boolean) {
  const claim = randomUUID();
  let slot;
  try {
    slot = await store.update(s => {
      if (resume) {
        const ticket = s.cold?.find(t => t.session === owner.session);
        if (ticket) return !ticket.done && ticket.until > Date.now() && !ticket.accounts.length ?
          "cold" as const : "missing" as const;
        if (!assigned(s, owner, Date.now())) return "missing" as const;
      }
      const current = reserve(s, owner, client, Date.now(), claim);
      return current === "empty" ? coldTicket(s, owner, client, Date.now()) : current;
    });
  } catch {
    // A lost write acknowledgement may already have consumed this slot.
    // Read the same owner first. Never allocate a replacement on a timeout.
    const { state } = await store.read();
    slot = assigned(state, owner, Date.now());
    if (!slot) return state.cold?.some(t => t.session === owner.session && !t.done && !t.accounts.length && t.until > Date.now())
      ? capacity("cold") : unavailable();
  }
  if (slot === "missing") return denied();
  if (typeof slot === "string") return capacity(slot);
  if (slot.attempt) return json(await tracking(slot));
  if (slot.phase === "retired") return resume ? unavailable() : fallback(store, owner, client);
  if (slot.phase === "reserved" && slot.claim?.id === claim) {
    const result = await publish(store, owner, slot, claim);
    if (result.kind === "cold") return resume ? unavailable() : fallback(store, owner, client);
    refill(store);
    return json(result);
  }
  if (slot.phase === "reserved" || slot.phase === "authorizing") return json({ kind: "waiting" });
  return json(await reviewOffers(store, owner, slot));
}

export async function POST(request: Request) {
  let body;
  try {
    checkOrigin(request);
    body = await bodyOf(request);
  } catch { return denied(); }

  try {
    const { action, quoteId, selectionId, hash, ids } = body;
    if (!enabled()) return unavailable();
    const owner = identity(request);
    if (action === "session") return await start(owner);
    if (!owner) return denied();
    const store = await poolStore();
    if (action === "reserve" || action === "resume")
      return await reservation(store, owner, clientTag(request), action === "resume");
    if (action === "fund") {
      const address = account(body.address);
      await store.update(s => claimAccount(s, owner, Date.now(), address));
      return json(await setup("fund", address));
    }
    if (action === "faucet" && typeof body.address === "string")
      return json(await coldFaucet(store, owner, body.address));
    if (action === "issuer" && typeof hash === "string") {
      await store.update(s => commitIssuer(s, owner, Date.now(), hash));
      return json({ hash });
    }
    if (action === "funded") {
      await store.update(s => {
        const ticket = coldProviderTicket(s, owner, Date.now());
        check(ticket.grants >= 2 &&
          ticket.accounts.length === 3 && ticket.dealers.length === 2, "Missing cold ticket.");
        ticket.done = true;
      });
      await reconcileIssuer(store);
      refill(store);
      return json({ ok: true });
    }
    if (action === "refresh") {
      check(Array.isArray(ids) && ids.length === 2 && ids.every(id => typeof id === "string"), "Invalid pair.");
      const claim = randomUUID();
      const slot = await store.update(s => refresh(s, owner, Date.now(), ids, claim));
      const result = await publish(store, owner, slot, claim);
      return result.kind === "cold" ? await fallback(store, owner, clientTag(request)) : json(result);
    }
    if (action === "select" && typeof quoteId === "string" && quoteId) {
      const slot = owned((await store.read()).state, owner, Date.now());
      return json(await reviewOffers(store, owner, slot, quoteId));
    }
    if (action === "confirm" && typeof quoteId === "string" && typeof selectionId === "string" &&
      typeof body.approvedFee === "string")
      return json(await settle(store, owner, quoteId, selectionId, body.approvedFee));
    if (action === "status") {
      const slot = owned((await store.read()).state, owner, Date.now());
      const current = slot.attempt ?? slot.selection;
      if (current) check(quoteId === current.quoteId && selectionId === (slot.attempt?.selectionId ?? slot.selection?.id)
        && body.approvedFee === (slot.attempt?.approvedFee ?? slot.selection?.limit), "Mismatched confirmation.");
      return json(slot.attempt ? await tracking(slot) :
        slot.phase === "authorizing" && (slot.claim?.until ?? 0) > Date.now() ?
          { kind: "waiting" } : { kind: "invalid", issue: "unavailable" });
    }
    if (action === "verify" && typeof hash === "string") return json(await verify(store, owner, hash));
    return denied();
  } catch {
    // Never pass storage, signer or RPC exception text to the browser or logs.
    return json({ error: "Sandbox request unavailable." }, 409);
  }
}
