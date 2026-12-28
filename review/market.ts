// In-memory demo only. All amounts use the desk's base-unit representation.
import { Address, xdr } from "@stellar/stellar-sdk";
import { expectedTree } from "../lib/auth.ts";
import { quoteHash } from "../lib/codec.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { lastLedger } from "../lib/exit/rules.ts";
import { check, payoff, RATE, type Terms } from "../lib/terms.ts";
import { v21 } from "../lib/exit/market.ts";
import type { Comparison, Limits, OfferView, OwnerRequest, Position, Selection } from "../lib/exit/types.ts";
import { archive } from "./archives.json";
import { dealer, owner, requestId } from "./scenes";

export const dealers = [
  "GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N",
  "GAGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYXH2",
];
export const borrower = "GABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQHGPC";
const now = () => Math.floor(Date.now() / 1000);
const reject = (error: string, status = 403) => Response.json({ error }, { status });
const remaining = (r: Pick<Position, "bRate" | "collateralShares">, payout: string) =>
  collateralAfter(BigInt(r.collateralShares), BigInt(r.bRate), BigInt(payout)).remaining;

export function snapshot(address: string, age = 0, updated = false): Position {
  const asOf = now() - age;
  const dRate = updated ? "1104306354581" : "1104305354581";
  return {
    ...v21, borrower: address, ledger: 6403937 + (updated ? 120 : 0), asOf, priceTime: asOf, liveUntil: 6500000,
    positionHash: "f".repeat(64), poolStatus: v21.allowedStatus, baseFee: "100", collateralShares: "114317209", collateral: "400044844",
    bRate: "3499428019222", debtShares: "90555900", debt: String(payoff(90555900n, BigInt(dRate))), dRate,
    maxApr: "29500000", cFactor: "9000000", lFactor: "9500000", xlmPrice: "4200000", usdcPrice: "10000000",
    healthFactor: "14365413", headroom: "121564288", payoutRoom: "400044844", walletUsdc: "0", walletXlm: "98543048858",
  };
}

function open(p: Position, limits: Limits): OwnerRequest {
  return { ...p, ...limits, id: requestId, version: 1, createdAt: now(), status: "open", responses: 0,
    retained: remaining(p, limits.maxPayout) };
}
function example() {
  return open(snapshot(borrower), { maxPayout: "252000000", repaymentCap: "100500000", maxFee: "5000000", expiresAt: now() + 600 });
}
function terms(r: OwnerRequest, dealer: string, payout: string, expiryLedger: number): Terms {
  const { guard, pool, debtAsset, collateralAsset, borrower, debtShares, repaymentCap: cap } = r;
  return { guard, pool, debtAsset, collateralAsset, borrower, debtShares, cap, dealer, payout, expiryLedger,
    nonce: dealer === dealers[0] ? "824959020163864044" : "9064921835474973113" };
}

type Action = {
  action?: string; dealer?: string; payout?: string; id?: string; hash?: string;
  borrower?: string; limits?: Limits; signature?: string; signedEntry?: string;
};

function dealerResponse(r: OwnerRequest, data: Action, scene: string) {
  const { action, dealer, payout } = data;
  if (!action) {
    const { borrower, ledger, asOf, debtShares, debt, dRate, collateralShares, collateral, bRate, repaymentCap,
      expiresAt, createdAt, version, id, status } = r;
    return Response.json({ ...v21, borrower, ledger, asOf, debtShares, debt, dRate, collateralShares, collateral,
      bRate, repaymentCap, expiresAt, createdAt, version, id, status });
  }
  if (!dealer || !dealers.includes(dealer)) return reject("Use a demo dealer.");
  const ledger = r.ledger + 2, asOf = now();
  const funding = {
    ledger, asOf, debt: r.debt, bRate: r.bRate, room: r.collateral,
    spendable: scene === "no-line" ? null : scene === "short" ? "63000000" : dealer === dealers[0] ? "107663163" : "107433265",
    ready: !["short", "no-line", "denied"].includes(scene),
    expiryLedger: lastLedger({ ledger, asOf, liveUntil: 0xffffffff }, r.expiresAt, asOf),
  };
  if (action === "inspect") return Response.json(funding);
  if (action === "preview" && payout) {
    // The UI validates the shape of an unsigned offer. There is no signature,
    // transaction envelope, submission target or usable credential in this fixture.
    const t = terms(r, dealer, payout, funding.expiryLedger);
    const unsigned = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({
        address: new Address(dealer).toScAddress(), nonce: 19n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
      })), rootInvocation: expectedTree(t, "dealer"),
    });
    const ticket = { purpose: "offer", guard: r.guard, actor: dealer, id: r.id, validUntil: Math.min(now() + 90, r.expiresAt),
      nonce: "x".repeat(43), tag: "z".repeat(43) };
    return Response.json({ funding, ticket, quote: { createdLedger: ledger, id: quoteHash(t), state: "OPEN",
      terms: t, unsignedEntry: unsigned.toXdr("base64") } });
  }
  if (action === "declineChallenge") return Response.json({ ticket: {
    purpose: "decline", guard: r.guard, actor: dealer, id: r.id, validUntil: Math.min(now() + 90, r.expiresAt),
    nonce: "d".repeat(43), tag: "z".repeat(43),
  } });
  if (action === "offer" && scene === "dealer-unknown") return reject("Local response unavailable.", 503);
  if (action === "outcome") return Response.json({ recorded: false });
  if ((action === "offer" || action === "decline") && !data.signature && !data.signedEntry)
    return Response.json({ recorded: true });
  return reject("Live actions disabled.");
}

function eligible(t: Terms, r: OwnerRequest, gross: string): OfferView {
  return { dealer: t.dealer, hash: quoteHash(t), payout: t.payout, retained: remaining(r, t.payout), gross,
    expiryLedger: t.expiryLedger, outcome: "eligible" };
}
function compare(r: OwnerRequest, scene: string): Comparison {
  const [a, b] = dealers;
  const t1 = terms(r, a, "252000000", r.ledger + 74), t2 = terms(r, b, "250000000", r.ledger + 76);
  const c: Comparison = { revision: 2, ledger: r.ledger + (scene === "07b" ? 4 : 11), asOf: now(), debt: r.debt, offers: [] };
  const waiting = (t: Terms, n: number): OfferView => ({ dealer: t.dealer, outcome: "waiting for accrual",
    earliestLedger: r.ledger + n, expiryLedger: t.expiryLedger, payout: t.payout, hash: quoteHash(t) });
  if (scene === "07b") c.offers = [waiting(t1, 7), waiting(t2, 9)];
  else if (scene === "declined") c.offers = [{ dealer: a, outcome: "declined" }];
  else if (scene === "unavailable") c.offers = [{ dealer: a, outcome: "unavailable", payout: t1.payout,
    hash: quoteHash(t1), expiryLedger: t1.expiryLedger }];
  else if (scene === "over-limit") c.offers = [{ ...eligible(t1, r, "6000000"), outcome: "over budget" }];
  else if (scene === "mixed") c.offers = [eligible(t1, r, "2491000"), waiting(t2, 15)];
  else if (scene !== "none") c.offers = [eligible(t2, r, "2469000"), eligible(t1, r, "2491000")];
  return c;
}
function select(r: OwnerRequest, comparison: Comparison, hash?: string): Selection | undefined {
  const offer = comparison.offers.find(o => o.hash === hash && o.outcome === "eligible");
  if (!offer?.payout || !offer.expiryLedger || !offer.gross) return;
  return { id: "local-selection", terms: terms(r, offer.dealer, offer.payout, offer.expiryLedger),
    comparison, gross: offer.gross, reviewedAt: now(), enabled: false, review: 1, authorizationHash: "", txHash: "" };
}

// The public result comes from the verified RFQ receipt. Private comparison
// and wallet observations are illustrative, marked Demo and never exported.
function archivedResult(): OwnerRequest {
  const { terms: t, collateral: c, ledger, debtSpent: spent, payout, refund, networkFee, txHash, quoteHash: hash } = archive;
  const r: OwnerRequest = {
    ...v21, id: requestId, version: 1, borrower: t.borrower, debt: spent, repaymentCap: t.cap, asOf: now() - 120,
    ledger: ledger - 12, status: "settled", collateral: String(BigInt(c.sharesBefore) * BigInt(c.bRate) / RATE),
    collateralShares: c.sharesBefore, debtShares: t.debtShares, dRate: archive.rate, bRate: c.bRate,
    maxPayout: "2550000000", maxFee: "10000000", expiresAt: now() - 10, createdAt: now() - 120, retained: c.remaining,
  };
  const other = { ...t, dealer: dealers[0], payout: "2521234567", nonce: "87496289343823" };
  const offers = [eligible(t, r, networkFee.debitStroops), eligible(other, r, "9679411")];
  check(offers[0].hash === hash && offers[0].retained === c.remaining && archive.residualDebt === "0" &&
    archive.residualShares === "0", "Archive mismatch.");
  const comparison = { revision: 2, ledger: ledger - 2, asOf: r.asOf + 100, debt: spent, offers };
  const unchanged = { xlm: "1100000000", usdc: "2400000000" };
  const observations = { beforeLedger: ledger - 1, afterLedger: ledger + 1, dealers: [
    { address: t.dealer, before: { usdc: "1500000000", xlm: "1200000000" },
      after: { usdc: String(1500000000n - BigInt(spent)), xlm: String(1200000000n + BigInt(payout)) } },
    { address: other.dealer, before: unchanged, after: unchanged },
  ] };
  return { ...r, responses: 2,
    selection: { id: "archive", terms: t, comparison, txHash, gross: networkFee.debitStroops, enabled: false,
      reviewedAt: comparison.asOf, review: 1, authorizationHash: "" },
    settlement: { txHash, ledger, quoteHash: hash, payout, retained: c.remaining, spent, refund,
      networkFee: { ...networkFee, label: "Network fee" }, observations, balancesVerified: true } };
}

function initialRequest(scene: string) {
  if (/^09[abc]$/.test(scene)) return archivedResult();
  if (!Object.hasOwn(owner, scene) && !Object.hasOwn(dealer, scene) && !["04b", "04c"].includes(scene)) return null;
  const r = example();
  if (!Object.hasOwn(owner, scene)) return r;
  const comparison = compare(r, scene);
  r.responses = comparison.offers.length;
  if (["08a", "08b", "pending", "failed"].includes(scene)) {
    r.status = scene === "pending" || scene === "failed" ? scene : "reviewing";
    r.selection = select(r, comparison, comparison.offers[0].hash);
  }
  return r;
}

export function createRequests(scene: string) {
  let position = snapshot(borrower), age = scene === "expired" ? 605 : scene === "stale" ? 125 : 0, updated = false;
  let request = initialRequest(scene);
  let comparisons = 0, compared: Comparison | undefined, uncertain = false;
  return (path: string, data: Action = {}, address?: string) => {
    if (path === "/api/dealer/" + requestId) return dealerResponse(request ?? example(), data, scene);
    if (path === "/api/positions" && data.borrower) {
      position = snapshot(data.borrower, age, updated);
      if (age) updated = true;
      age = 0;
      const withdrawal = scene === "blocked" ? { result: "blocked", amount: "238098491" } : undefined;
      return Response.json({ state: "eligible", borrower: position.borrower, position, ledger: position.ledger,
        asOf: position.asOf, withdrawal });
    }
    if (path !== "/api/requests") return reject("Unavailable in local review.");
    switch (data.action) {
      case undefined:
        if (uncertain) { uncertain = false; return Response.json({ request: null }); }
        return Response.json({ request: request?.borrower === address ? request : null });
      case "challenge":
        return Response.json({ challenge: { id: requestId, version: 1, nonce: "x".repeat(43),
          snapshot: { ...position, asOf: now() }, validUntil: now() + 90 } });
      case "create":
        if (!data.limits || data.signature) return reject("Local limits required.");
        request = open(position, data.limits);
        break;
      case "recoveryChallenge":
        return data.id === requestId ? Response.json({ ticket: { id: requestId } }) : reject("Use the local demo link.", 404);
      case "recover":
        if (data.id !== requestId) return reject("Unknown demo request.", 404);
        request ??= example();
        break;
      case "compare": {
        if (!request) return reject("Missing request.");
        const stage = scene === "mixed" ? (comparisons++ ? "07c" : "mixed") :
          ["07a", "07b"].includes(scene) ? (comparisons++ ? "07c" : "07b") :
          Object.hasOwn(owner, scene) ? scene : "none";
        compared = compare(request, stage);
        return Response.json({ comparison: compared });
      }
      case "select": {
        if (scene === "unknown") { uncertain = true; return reject("Demo timeout.", 503); }
        const selection = request && compared && select(request, compared, data.hash);
        if (!selection || !request) return reject("Offer unavailable.", 400);
        request = { ...request, status: "reviewing", selection };
        break;
      }
      case "reprice": case "reconcile": break;
      case "cancel": if (request) request = { ...request, status: "cancelled" }; break;
      case "evidence": return reject("Demo balances and comparison are not part of the archive.");
      default: return reject("Live actions disabled.");
    }
    return Response.json({ request });
  };
}
