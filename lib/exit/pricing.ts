import { Account, Contract, type Transaction, type xdr } from "@stellar/stellar-sdk";
import { assembleClose, checkCloseTx, closeArgs, insertDealer, validateAuth, verifyDraft, verifySigned } from "../auth.ts";
import { ensureBlendEmissionFootprint } from "../blend-footprint.ts";
import { builder, checkDigest } from "../chain.ts";
import { quoteHash, randomNonce } from "../codec.ts";
import { feeBid } from "../sandbox-fee.ts";
import { check, payoff, positive, UNIT, verifyAccrual, type Quote, type Terms } from "../terms.ts";
import { Rejection, requireCheck, VerificationError, type CheckReason } from "./errors.ts";
import { repaymentWindow, refundRateLimit } from "./limits.ts";
import { requestMarket, v2, v21, type BlendMarket } from "./market.ts";
import { authNonce, snapshot, type MarketNetwork, type MarketRead, type Simulation } from "./network.ts";
import { additionalKeys, checkFootprint } from "./resources.ts";
import { checkBounds, lastLedger, matchTerms, SIGNING_ROOM, SUBMISSION_ROOM } from "./rules.ts";
import { forDealer, type ExitRecord } from "./store.ts";
import type { DealerRequest, Funding } from "./types.ts";

export type Clock = () => number;
export type PublicPolicy = {
  request: DealerRequest; positionHash: string; configHash?: string; maxApr: string;
  cFactor: string; lFactor: string; checked: ExitRecord["checked"];
  projectedRateBound: string; maxDebtRate: string;
};

// No private payout, fee, retained amount or owner state is available to
// either pricing or simulation. Both rate bounds depend only on public inputs.
export function policy(r: ExitRecord, now: number): PublicPolicy {
  const { positionHash, configHash, maxApr, cFactor, lFactor } = r.snapshot;
  return { request: forDealer(r, now), positionHash, configHash, maxApr, cFactor, lFactor,
    checked: r.checked, projectedRateBound: r.projectedRateBound, maxDebtRate: r.maxDebtRate };
}

function checkRead(live: MarketRead, rules: PublicPolicy, now: number) {
  const p = live.position, r = rules.request;
  const market = requestMarket(r);
  requireCheck(p.ledger >= rules.checked.ledger && p.asOf >= rules.checked.asOf &&
    p.asOf <= now + 5 && now - p.asOf <= 30, "stale_read");
  check(p.borrower === r.borrower && requestMarket(p) === market && p.poolStatus === market.allowedStatus &&
    p.liveUntil >= p.ledger + r.expiresAt - p.asOf && p.positionHash === rules.positionHash &&
    p.configHash === rules.configHash && p.maxApr === rules.maxApr && p.cFactor === rules.cFactor &&
    p.lFactor === rules.lFactor && p.debtShares === r.debtShares && p.collateralShares === r.collateralShares &&
    positive(p.bRate) >= positive(r.bRate) && positive(p.dRate) >= positive(rules.checked.dRate) &&
    positive(p.healthFactor) >= UNIT && p.headroom !== null && live.borrower.usdc === "0" && p.walletUsdc === "0" &&
    positive(p.debt) === payoff(positive(p.debtShares), positive(p.dRate)) &&
    positive(p.baseFee) <= BigInt(market.inclusionBid), "Position changed.");
  const { rate } = repaymentWindow(p, r.expiresAt);
  const ceiling = refundRateLimit(positive(r.repaymentCap), positive(r.debtShares));
  requireCheck(ceiling === positive(rules.maxDebtRate) && rate <= positive(rules.projectedRateBound) &&
    rate <= ceiling && positive(p.debt) < positive(r.repaymentCap), "repayment_cap");
}

export class CrossedLedger extends Error {}

// A simulation crossing a ledger close starts a new coherent read. A
// protocol refusal or signature error is never a reason to retry a write.
export async function aligned<T>(net: MarketNetwork, rules: PublicPolicy, dealers: string[], offers: Quote[],
  now: Clock, work: (live: MarketRead) => Promise<T>): Promise<T> {
  const r = rules.request;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (now() + SUBMISSION_ROOM >= r.expiresAt)
      throw new VerificationError("request_window");
    let stage: CheckReason = "market_read";
    try {
      const live = await net.current(r.borrower, dealers, offers, requestMarket(r));
      stage = "position";
      checkRead(live, rules, now());
      stage = "verification";
      const result = await work(live);
      requireCheck(now() + SUBMISSION_ROOM < r.expiresAt, "request_window");
      requireCheck(now() - live.position.asOf <= 30, "stale_read");
      return result;
    } catch (e) {
      if (e instanceof Rejection) throw e;
      if (!(e instanceof CrossedLedger)) throw new VerificationError(stage);
    }
  }
  throw new VerificationError("ledger_changed");
}

export function funding(live: MarketRead, r: DealerRequest, dealer: string, now: number): Funding {
  const { ledger, asOf, debt, bRate, payoutRoom: room } = live.position;
  const { spendable, permitted } = live.accounts[dealer];
  const expiryLedger = lastLedger(live.position, r.expiresAt, now);
  const ready = permitted && spendable !== null && BigInt(spendable) >= positive(r.repaymentCap) &&
    expiryLedger >= ledger + SIGNING_ROOM;
  return { ledger, asOf, debt, bRate, room, spendable, expiryLedger, ready };
}

function raw(live: MarketRead, r: DealerRequest, t: Terms) {
  const tx = builder(new Account(t.borrower, live.sequence))
    .addOperation(new Contract(t.guard).call("execute_close", ...closeArgs(t)))
    .setTimebounds(0, r.expiresAt - 1).setLedgerbounds(0, t.expiryLedger + 1).build();
  checkBounds(tx, t, r.expiresAt);
  return tx;
}

async function simulate(net: MarketNetwork, live: MarketRead, terms: Terms,
  tx: Transaction, mode: "record" | "enforce") {
  try {
    const result = await net.simulate(tx, mode);
    if (result.latestLedger !== live.position.ledger) throw new CrossedLedger();
    check(!result.transactionData.build().ext.value?.archivedSorobanEntries.length, "Restoration required.");
    checkDigest(terms, result.result.retval);
    return result;
  } catch (e) {
    if (e instanceof CrossedLedger || e instanceof Rejection) throw e;
    throw new VerificationError(mode === "record" ? "simulation_record" : "simulation_enforce");
  }
}

export async function draft(net: MarketNetwork, live: MarketRead, r: DealerRequest,
  dealer: string, payout: string, now: Clock) {
  const m = requestMarket(r);
  check(requestMarket(live.position) === m && live.position.poolStatus === m.allowedStatus, "Market changed.");
  const f = funding(live, r, dealer, now());
  if (!f.ready || positive(payout) > BigInt(f.room))
    throw new Rejection(409, "Check the payout, dealer funding and expiry.");
  const { guard, pool, borrower, debtAsset, collateralAsset, debtShares, repaymentCap: cap } = r;
  const terms: Terms = { guard, pool, borrower, dealer, debtAsset, collateralAsset, debtShares, cap, payout,
    expiryLedger: f.expiryLedger, nonce: randomNonce() };
  const sim = await simulate(net, live, terms, raw(live, r, terms), "record");
  const unsignedEntry = validateAuth(sim.result.auth, terms).toXdr("base64");
  const quote: Quote = { state: "OPEN", createdLedger: f.ledger, id: quoteHash(terms), terms, unsignedEntry };
  verifyDraft(quote);
  const state = await net.availability(quote);
  if (state.ledger !== f.ledger) throw new CrossedLedger();
  check(state.unused, "Nonce or quote already consumed.");
  return { funding: f, quote };
}

export function executable(live: MarketRead, r: DealerRequest, q: Quote, accepting = false) {
  const { terms: t } = q;
  matchTerms(r, t, t.dealer, t.payout);
  verifySigned(q);
  const p = live.position;
  const m = requestMarket(r);
  requireCheck(requestMarket(p) === m && p.poolStatus === m.allowedStatus, "position");
  const account = live.accounts[t.dealer];
  check(q.id === quoteHash(t) && q.createdLedger <= p.ledger && !live.used.has(q.id), "Offer unavailable.");
  requireCheck(t.expiryLedger >= p.ledger + (accepting ? SIGNING_ROOM : 1),
    t.expiryLedger <= p.ledger ? "offer_expired" : "offer_window");
  requireCheck(t.expiryLedger <= p.liveUntil, "position");
  requireCheck(account.permitted && account.spendable !== null && BigInt(account.spendable) >= positive(t.cap), "funding");
  requireCheck(positive(t.payout) <= BigInt(p.payoutRoom), "position");
  const before = snapshot(live, t.dealer);
  if (!accepting) {
    requireCheck(before.positionXdr === q.signedAt?.positionXdr, "position");
    try { verifyAccrual(q, before); } catch { throw new VerificationError("accrual"); }
  }
  return before;
}

export async function prepare(net: MarketNetwork, live: MarketRead, r: DealerRequest, q: Quote, accepting = false) {
  const before = executable(live, r, q, accepting);
  const call = raw(live, r, q.terms);
  const recorded = await simulate(net, live, q.terms, call, "record");
  const withDealer = insertDealer(call, recorded.result.auth, q);
  const enforced = await simulate(net, live, q.terms, withDealer, "enforce");
  const tx = await requiredClose(withDealer, enforced, live, r, q);
  return { tx, before, gross: String(feeBid(tx)) };
}

// Price the fresh simulation in both paths. At recheck this is a comparison
// copy only. An already writable approved key must not hide a new padding cost.
async function requiredClose(call: Transaction, enforced: Simulation, live: MarketRead, r: DealerRequest, q: Quote) {
  const market = requestMarket(r);
  const assembled = assembleClose(call, enforced, q);
  checkFootprint(assembled, q.terms, authNonce(q));
  const { tx, extraResourceFee } = await ensureBlendEmissionFootprint(
    assembled,
    async () => {
      check(live.emissionEntries, "Missing Blend emission observation.");
      return { entries: live.emissionEntries, latestLedger: live.position.ledger };
    },
    { minLedger: enforced.latestLedger, market },
  );
  checkCloseTx(tx, q);
  checkBounds(tx, q.terms, r.expiresAt);
  checkFootprint(tx, q.terms, authNonce(q));
  const gross = feeBid(tx, enforced.minResourceFee);
  check(gross === BigInt(market.inclusionBid) + positive(enforced.minResourceFee) + extraResourceFee, "Inconsistent resource bid.");
  return tx;
}

export function footprintCovers(approved: xdr.LedgerFootprint, needed: xdr.LedgerFootprint, borrower: string,
  market: BlendMarket = v2) {
  if (approved.equals(needed)) return true;
  const encode = (keys: xdr.LedgerKey[]) => keys.map(k => k.toXdr("base64"));
  const aRO = new Set(encode(approved.readOnly));
  const aRW = new Set(encode(approved.readWrite));
  const nRO = new Set(encode(needed.readOnly));
  const nRW = new Set(encode(needed.readWrite));
  if (aRO.size !== approved.readOnly.length || aRW.size !== approved.readWrite.length ||
      nRO.size !== needed.readOnly.length || nRW.size !== needed.readWrite.length) return false;
  const aAll = new Set([...aRO, ...aRW]);
  const nAll = new Set([...nRO, ...nRW]);
  if (aAll.size !== aRO.size + aRW.size || nAll.size !== nRO.size + nRW.size || aAll.size !== nAll.size) return false;
  for (const key of aAll) if (!nAll.has(key)) return false;
  const emis = new Set(encode(additionalKeys(borrower, market).emissions));
  for (const key of nRW) if (!aRW.has(key)) return false;
  for (const key of nRO) if (!aRO.has(key) && !(aRW.has(key) && emis.has(key))) return false;
  return true;
}

// Fixed numeric allowlist only. Never log the envelope, keys, authorization,
// request identifiers or raw error. Keep these out of the HTTP response.
function resourceMetrics(data: xdr.SorobanTransactionData, gross: bigint) {
  const { instructions, diskReadBytes, writeBytes, footprint } = data.resources;
  return { instructions, diskReadBytes, writeBytes, resourceFee: Number(data.resourceFee),
    gross: Number(gross), readOnly: footprint.readOnly.length, readWrite: footprint.readWrite.length };
}

function sufficient(tx: Transaction, required: Transaction, borrower: string, market: BlendMarket) {
  const wire = tx.toEnvelope();
  const fresh = required.toEnvelope();
  check(wire.type === "envelopeTypeTx" && wire.value.tx.ext.type === "sorobanData" &&
    fresh.type === "envelopeTypeTx" && fresh.value.tx.ext.type === "sorobanData", "Invalid envelope.");
  const approved = wire.value.tx.ext.value;
  const needed = fresh.value.tx.ext.value;
  const a = approved.resources, n = needed.resources;
  const gross = feeBid(tx), minimum = feeBid(required);
  const feeOk = gross === approved.resourceFee + BigInt(market.inclusionBid) && gross >= minimum &&
    approved.resourceFee >= needed.resourceFee;
  const checks = {
    resourceFee: feeOk, ext: approved.ext.equals(needed.ext),
    footprint: footprintCovers(a.footprint, n.footprint, borrower, market),
    instructions: a.instructions >= n.instructions, diskReadBytes: a.diskReadBytes >= n.diskReadBytes,
    writeBytes: a.writeBytes >= n.writeBytes,
  };
  const fields = Object.entries(checks).filter(([, ok]) => !ok).map(([field]) => field);
  if (!fields.length) return;
  const reason = feeOk ? "resources" : "resource_fee";
  if (market === v21 && process.env.VERCEL_ENV === "preview") {
    console.warn(JSON.stringify({ event: "rfq.resources", reason, fields,
      prepared: resourceMetrics(approved, gross), fresh: resourceMetrics(needed, minimum) }));
  }
  throw new VerificationError(reason);
}

// Re-simulate the exact approved body. The borrower signature never goes
// to the simulation RPC, and no new nonce, resource budget or fee is inserted.
export async function recheck(net: MarketNetwork, live: MarketRead, r: DealerRequest, q: Quote, tx: Transaction) {
  const before = executable(live, r, q);
  checkCloseTx(tx, q);
  checkBounds(tx, q.terms, r.expiresAt);
  checkFootprint(tx, q.terms, authNonce(q));
  requireCheck(!tx.signatures.length && BigInt(tx.sequence) === BigInt(live.sequence) + 1n, "sequence");
  requireCheck(feeBid(tx) <= BigInt(live.position.walletXlm), "fee_balance");
  const enforced = await simulate(net, live, q.terms, tx, "enforce");
  const required = await requiredClose(tx, enforced, live, r, q);
  sufficient(tx, required, q.terms.borrower, requestMarket(r));
  return before;
}
