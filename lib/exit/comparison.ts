import { SorobanDataBuilder, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { checkCloseTx } from "../auth.ts";
import { quoteHash } from "../codec.ts";
import { collateralAfter } from "../collateral.ts";
import { feeBid } from "../sandbox-fee.ts";
import { check, earliestReview, positive, XLM_UNIT, type Quote } from "../terms.ts";
import { VerificationError, type CheckReason } from "./errors.ts";
import { fitsFee } from "./limits.ts";
import { requestMarket, v21, type BlendMarket } from "./market.ts";
import type { MarketNetwork, MarketRead } from "./network.ts";
import { aligned, CrossedLedger, policy, prepare, type Clock } from "./pricing.ts";
import { V21_CPU } from "./resources.ts";
import { checkBounds } from "./rules.ts";
import { bookOf, type ExitRecord, type Participant } from "./store.ts";
import type { Comparison, DealerRequest, OfferView } from "./types.ts";

type Evaluated = { view: OfferView; tx?: Transaction; quote?: Quote; failure?: CheckReason };

// Only the borrower review may use private fee headroom. Reserve up to 10%
// of the enforced resource fee (including Blend writes) before pinning the
// hash. Both preflights still compare against fresh, unpadded requirements.
function reserveResourceFee(tx: Transaction, maxFee: bigint, spendable: bigint, market: BlendMarket) {
  const gross = feeBid(tx);
  const ceiling = [maxFee, spendable, XLM_UNIT / 2n].reduce((a, b) => a < b ? a : b);
  if (market !== v21 && gross >= ceiling) return tx;
  const wire = tx.toEnvelope();
  check(!tx.signatures.length && wire.type === "envelopeTypeTx" && wire.value.tx.ext.type === "sorobanData",
    "Expected an unsigned RFQ close.");
  const data = wire.value.tx.ext.value;
  const builder = new SorobanDataBuilder(data);
  const cpuCost = market === v21 ? V21_CPU.cost : 0n;
  if (market === v21) {
    // Reserve once, after Blend emission promotion and before fixing the hash.
    const r = data.resources, instructions = r.instructions + V21_CPU.increment;
    if (instructions > V21_CPU.limit || gross + cpuCost > ceiling) throw new VerificationError("over_budget");
    builder.setResources(instructions, r.diskReadBytes, r.writeBytes);
  }
  const margin = (data.resourceFee + cpuCost + 9n) / 10n;
  const room = ceiling - gross - cpuCost;
  const reserve = cpuCost + (margin < room ? margin : room);
  const sorobanData = builder.setResourceFee(data.resourceFee + reserve).build();
  const reviewed = TransactionBuilder.cloneFrom(tx, { fee: market.inclusionBid, sorobanData }).build();
  check(feeBid(reviewed) === gross + reserve && gross + reserve <= ceiling, "Inconsistent RFQ resource fee.");
  return reviewed;
}

async function assess(net: MarketNetwork, read: MarketRead, request: DealerRequest, r: ExitRecord,
  { dealer, offer: q }: Participant): Promise<Evaluated> {
  if (!q) return { view: { dealer, outcome: "declined" } };
  const { payout, expiryLedger } = q.terms;
  const p = read.position;
  const view: OfferView = { dealer, hash: q.id, payout, expiryLedger, outcome: "unavailable" };
  try {
    if (q.id !== quoteHash(q.terms) || !q.signedAt || read.used.has(q.id)) return { view };
    if (p.ledger >= expiryLedger) return { view: { ...view, outcome: "expired" }, failure: "offer_expired" };
    const a = read.accounts[dealer];
    if (!a.permitted || a.spendable === null || BigInt(a.spendable) < positive(request.repaymentCap))
      return { view: { ...view, outcome: "insufficient funding" }, failure: "funding" };
    const earliestLedger = earliestReview(q, q.signedAt);
    if (p.ledger < earliestLedger || positive(p.debt) <= positive(q.signedAt.debt))
      return { view: { ...view, outcome: "waiting for accrual", earliestLedger }, failure: "accrual" };
    const { tx: required } = await prepare(net, read, request, q);
    const tx = reserveResourceFee(required, positive(r.limits.maxFee), BigInt(p.walletXlm), requestMarket(request));
    checkCloseTx(tx, q);
    checkBounds(tx, q.terms, request.expiresAt);
    const gross = String(feeBid(tx));
    const retained = collateralAfter(positive(p.collateralShares), positive(p.bRate), positive(payout)).remaining;
    const affordable = positive(payout) <= positive(r.limits.maxPayout) &&
      positive(gross) <= positive(r.limits.maxFee) && fitsFee(p, positive(gross));
    const priced = { ...view, gross, retained };
    return affordable ? { tx, quote: q, view: { ...priced, outcome: "eligible" } } :
      { view: { ...priced, outcome: "over budget" }, failure: "over_budget" };
  } catch (e) {
    if (e instanceof CrossedLedger) throw e;
    return { view, failure: e instanceof VerificationError ? e.reason : "verification" };
  }
}

// Sort only executable, affordable offers. Preserve the arrival order in
// the unranked section. Digests provide deterministic ties, never validity.
export function rank(a: OfferView, b: OfferView) {
  if (a.outcome !== "eligible" || b.outcome !== "eligible")
    return Number(b.outcome === "eligible") - Number(a.outcome === "eligible");
  if (a.retained !== b.retained) return BigInt(a.retained!) > BigInt(b.retained!) ? -1 : 1;
  if (a.gross !== b.gross) return BigInt(a.gross!) < BigInt(b.gross!) ? -1 : 1;
  return a.hash! < b.hash! ? -1 : a.hash! > b.hash! ? 1 : 0;
}

export async function compare(r: ExitRecord, net: MarketNetwork, now: Clock, selected?: string) {
  const { participants, revision } = bookOf(r);
  const quotes = participants.flatMap(p => p.offer ? [p.offer] : []);
  const rules = policy(r, now());
  return aligned(net, rules, quotes.map(q => q.terms.dealer), quotes, now, async read => {
    const { ledger, asOf, debt } = read.position;
    const rows = await Promise.all(participants.map(p => assess(net, read, rules.request, r, p)));
    const comparison: Comparison = { revision, ledger, asOf, debt, offers: rows.map(row => row.view).sort(rank) };
    const chosen = selected ? rows.find(row => row.quote?.id === selected) : undefined;
    // Keep diagnostics server-side. A failed row must never become a selection.
    const failure = selected && !chosen ? rows.find(row => row.view.hash === selected)?.failure : undefined;
    return { comparison, chosen, failure };
  });
}
