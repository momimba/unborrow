import { draftAt, type readPosition } from "./chain.ts";
import { checkDrafts, type Participants } from "./competition.ts";
import { compareWithdrawals, type MeasuredPosition } from "./sandbox.ts";
import { SANDBOX_PAYOUTS, type Snapshot } from "./terms.ts";

// The funding location never changes the signed RFQ terms or guard pins.
// Run independent withdrawal probes while the guard records both draft trees.
export async function draftPair(run: Participants,
  position: Awaited<ReturnType<typeof readPosition>> | MeasuredPosition, opened?: Snapshot) {
  const { borrower, dealers, recipient, sandboxLoan } = run;
  const requests = dealers.map((dealer, i) => ({
    atDraft: position.forDealer(dealer),
    terms: { borrower, dealer, payout: String(SANDBOX_PAYOUTS[i]) },
  }));
  const [quotes, probes] = await Promise.all([
    Promise.all(dealers.map((dealer, i) => draftAt(borrower, dealer, position, SANDBOX_PAYOUTS[i]))),
    compareWithdrawals(sandboxLoan, requests, recipient, "oracle" in position ? position : undefined),
  ]);
  for (const [i, q] of quotes.entries()) {
    const other = quotes[1 - i];
    const otherDealer = other.terms.dealer;
    q.sandbox = { before: probes[i], competition: {
      recipient, otherId: other.id, otherDealer, otherBalances: position.forDealer(otherDealer).dealer,
    }, ...(opened ? { warm: { opened } } : {}) };
  }
  checkDrafts(quotes, run);
  return quotes;
}
