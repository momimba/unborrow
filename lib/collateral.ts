import { check, RATE, type Collateral } from "./terms.ts";

// Blend V2 rounds a withdrawal up to whole bToken base units, then rounds
// the value of the remaining shares down. The deposit is not a share balance.
export function collateralAfter(shares: bigint, bRate: bigint, payout: bigint): Collateral {
  check(shares >= 0n && bRate > 0n && payout > 0n, "Invalid collateral or reserve index.");
  const burned = (payout * RATE + bRate - 1n) / bRate;
  check(shares >= burned, "Insufficient XLM collateral for this payout.");
  const left = shares - burned;
  return {
    bRate: String(bRate), sharesBefore: String(shares), sharesBurned: String(burned),
    sharesLeft: String(left), remaining: String(left * bRate / RATE),
  };
}
