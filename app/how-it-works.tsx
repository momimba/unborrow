import rfq from "../records/receipts/rfq.json";
import { verifySaved } from "../lib/receipts.ts";
import { amount, RATE, SANDBOX_PAYOUTS } from "../lib/terms.ts";
import HowItWorksDialog from "./how-it-works-dialog";
import { onIceExample } from "./proofs/on-ice/example";

// Decode the pinned RFQ on the server. Only the winning quote was consumed.
// A is the fixed Sandbox comparison, never a second payment or a live price.
const result = verifySaved(rfq.txHash, rfq);
if (result.quoteHash !== "48a4798f82de5b6dbeec32e9eff49c0fee9af228bb3a6773663333dc34aecc70" ||
    result.payout !== String(SANDBOX_PAYOUTS[1]) || result.residualDebt !== "0" || result.residualShares !== "0") {
  throw new Error("The archived Sandbox winner does not match the recorded example");
}

const { collateral } = result;
const record = {
  onIce: onIceExample,
  receipt: "/receipt/" + result.txHash + "?source=saved_archive",
  quoteA: amount(SANDBOX_PAYOUTS[0]),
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
