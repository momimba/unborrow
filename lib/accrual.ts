import { server, snapshot, unchanged } from "./chain.ts";
import { delay } from "./retry.ts";
import { check, type Quote, verifyAccrual } from "./terms.ts";

const live = {
  latest: async () => (await server.getLatestLedger()).sequence,
  snapshot,
  wait: delay,
};

// Poll the head cheaply, then read the live projected debt only on a new close.
// The coordinator and client independently repeat verifyAccrual on the review.
export async function waitForAccrual(q: Quote, progress: (ledger: number) => void, reads = live) {
  const start = q.signedAt;
  check(start && q.state === "DEALER_SIGNED" && q.sandbox, "Expected a signed Sandbox quote.");
  let ledger = start.ledger;
  const deadline = Date.now() + 75_000;
  // Bound in-flight reads too, even if a transport retries or never responds.
  async function bounded<T>(fn: () => Promise<T>) {
    const remaining = deadline - Date.now();
    check(remaining > 0, "Sandbox accrual check timed out.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Sandbox accrual check timed out.")), remaining);
    });
    try { return await Promise.race([fn(), timeout]); }
    finally { clearTimeout(timer); }
  }
  progress(ledger);
  for (let poll = 0; poll < 75 && Date.now() < deadline; poll++) {
    if (poll) await bounded(() => reads.wait(850));
    const head = await bounded(() => reads.latest());
    check(head < q.terms.expiryLedger, "Quote expires before settlement.");
    check(head <= start.ledger + 18, "Outside the settlement window.");
    if (head <= ledger) continue;
    const now = await bounded(() => reads.snapshot(q.terms.borrower, q.terms.dealer));
    if (now.ledger < head) continue;
    check(now.ledger < q.terms.expiryLedger && now.ledger <= start.ledger + 18, "Outside the settlement window.");
    unchanged(start, now);
    ledger = now.ledger;
    progress(ledger);
    if (BigInt(now.debt) <= BigInt(start.debt)) continue;
    verifyAccrual(q, now);
    check(Date.now() < deadline, "Sandbox accrual check timed out.");
    return now;
  }
  throw new Error("No verified debt increase within the Sandbox wait limit.");
}
