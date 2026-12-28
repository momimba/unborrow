import { competitiveV21, verifySaved } from "../lib/receipts.ts";
import { amount, RATE } from "../lib/terms.ts";
import HowItWorksDialog from "./how-it-works-dialog";
import { onIceExample } from "./proofs/on-ice/example";
import { demo } from "./sandbox/demo";

const rfq = competitiveV21.find(r => r.txHash === demo.txHash);
if (!rfq) throw new Error("Missing Sandbox V2.1 receipt");
const result = verifySaved(demo.txHash, rfq);
const [dealerA, dealerB] = demo.offers;
if (result.quoteHash !== dealerB.hash || result.payout !== dealerB.payout ||
    result.residualDebt !== "0" || result.residualShares !== "0") {
  throw new Error("The archived V2.1 winner does not match the recorded example");
}

const { collateral } = result;
const record = {
  onIce: onIceExample,
  receipt: "/receipt/" + result.txHash + "?source=saved_archive",
  quoteA: amount(dealerA.payout),
  payout: amount(result.payout),
  repaid: amount(result.debtSpent),
  residual: amount(result.residualDebt),
  shares: result.terms.debtShares,
  sharesLeft: result.residualShares,
  // Use the receipt's supply index at settlement, not the original deposit.
  collateral: amount(BigInt(collateral.sharesBefore) * BigInt(collateral.bRate) / RATE),
  remaining: amount(collateral.remaining),
};

export type RecordedClose = typeof record;

export default function HowItWorks() {
  return <HowItWorksDialog record={record} />;
}
