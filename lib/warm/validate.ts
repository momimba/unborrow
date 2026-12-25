import { assertTestnet, readPosition, unchanged } from "../chain.ts";
import type { Participants } from "../competition.ts";
import { positionMetrics, prices } from "../sandbox.ts";
import { CAP, check, LIFETIME, PRINCIPAL, type Snapshot, XLM_UNIT } from "../terms.ts";

export function checkPosition(run: Participants, position: Awaited<ReturnType<typeof readPosition>>,
  oracle: Awaited<ReturnType<typeof prices>>, opened?: Snapshot) {
  const { observation: now, liveUntil, cFactor, lFactor } = position;
  check(now.ledger + LIFETIME + 5 < liveUntil && now.borrower.usdc === "0" &&
    BigInt(now.borrower.xlm) > 3n * XLM_UNIT && BigInt(now.debtShares) > 0n &&
    BigInt(now.debt) >= PRINCIPAL && BigInt(now.debt) <= CAP, "Unusable loan or ledger TTL.");
  check(run.dealers.length === 2 && new Set([run.borrower, run.recipient, ...run.dealers]).size === 4,
    "Missing independent dealers.");
  for (const dealer of run.dealers) {
    const { usdc, xlm } = position.forDealer(dealer).dealer;
    check(BigInt(usdc) >= CAP && BigInt(xlm) > 3n * XLM_UNIT, "Insufficient dealer funds.");
  }
  check(oracle.ledgers.every(l => l === now.ledger), "Mixed price observations.");
  const metrics = positionMetrics(BigInt(now.collateralShares), BigInt(now.bRate), BigInt(now.debt),
    cFactor, lFactor, BigInt(oracle.xlm), BigInt(oracle.usdc), oracle.decimals);
  check(BigInt(metrics.healthFactor) > BigInt(metrics.healthScale), "Unhealthy Testnet position.");
  if (opened) {
    unchanged(opened, now);
    check(now.ledger >= opened.ledger && BigInt(now.debt) >= BigInt(opened.debt), "Stale warm observation.");
  }
  return { ...position, oracle };
}

export async function validatePosition(run: Participants, opened?: Snapshot) {
  const { borrower, dealers } = run;
  for (let attempt = 0; attempt < 4; attempt++) {
    const [position, oracle] = await Promise.all([
      readPosition(borrower, dealers[0], dealers[1]), prices(borrower), assertTestnet(),
    ]);
    if (oracle.ledgers.every(l => l === position.observation.ledger))
      return checkPosition(run, position, oracle, opened);
  }
  throw new Error("Cannot align the price and loan observations.");
}
