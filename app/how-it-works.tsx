import { exampleReceipt as rfq, verifySaved } from "../lib/receipts.ts";
import { amount, RATE, SANDBOX_PAYOUTS } from "../lib/terms.ts";
import HowItWorksDialog from "./how-it-works-dialog";
import { onIceExample } from "./proofs/on-ice/example";

// Decode the winner on the server. Both signed asks matched the Sandbox prices.
const result = verifySaved(rfq.txHash, rfq);
if (result.quoteHash !== "c65358371887f74d68f769369e04d48c9bcfcf5448cd00e661a0d69a5d3851af" ||
    result.payout !== String(SANDBOX_PAYOUTS[1]) || result.residualDebt !== "0" || result.residualShares !== "0") {
  throw new Error("The archived V2.1 winner does not match the recorded example");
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
