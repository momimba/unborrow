import { sandboxFixture } from "../../sandbox/preview";
import { Review } from "./review";

// Keep the ready preview free of settlement data and any prepared transaction.
export function Preview({ settled }: { settled: boolean }) {
  const { ready, proof, maxFee } = sandboxFixture("preview-settled");
  return <Review preview quote={settled ? { ...ready, state: "SETTLED", proof } : ready}
    maxFee={settled ? undefined : maxFee} ledger={settled ? undefined : ready.before.ledger}>
    {!settled && <button disabled type="button" className="button primary wide">Sign and submit</button>}
  </Review>;
}
