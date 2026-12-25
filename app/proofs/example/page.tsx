import saved from "../../../records/receipts/stage3-wallet.json";
import { verifySaved } from "../../../lib/receipts.ts";
import { ReceiptView } from "../../receipt-view";

export const metadata = { title: "Saved settlement example" };

export default function Example() {
  return <ReceiptView example result={verifySaved(saved.txHash, saved)} />;
}
