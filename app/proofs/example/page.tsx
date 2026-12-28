import { exampleReceipt as saved, verifySaved } from "../../../lib/receipts.ts";
import { ReceiptView } from "../../receipt-view";

export const metadata = { title: "Saved settlement example" };

export default function Example() {
  return <ReceiptView example result={verifySaved(saved.txHash, saved)} />;
}
