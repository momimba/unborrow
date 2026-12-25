import { positionMetrics } from "../sandbox.ts";
import { check, payoff, RATE, UNIT } from "../terms.ts";
import type { Inspection, Position } from "./types.ts";
import { marketFor, type BlendMarket } from "./market.ts";
import { minimumGrossFee } from "./limits.ts";

export type Reserve = {
  asset: string; scalar: bigint;
  config: { index: number; decimals: number; enabled: boolean; c_factor: number; l_factor: number;
    util: number; r_base: number; r_one: number; r_two: number; r_three: number };
  data: { b_rate: bigint; d_rate: bigint; b_supply: bigint; d_supply: bigint; last_time: bigint; ir_mod: bigint };
};
export type PositionInputs = {
  market: BlendMarket; borrower: string; positionHash: string;
  ledger: number; asOf: number; liveUntil: number; status: number; baseFee: number;
  collateralShares: bigint; debtShares: bigint; collateral: Reserve; debt: Reserve;
  xlmPrice: bigint; usdcPrice: bigint; priceTime: number; minCollateral: bigint;
  poolXlm: bigint; walletUsdc: bigint | null; walletXlm: bigint;
  signerAllowed: boolean; inLiquidation: boolean; hasUsdcBalance: boolean;
};

function greatest(upper: bigint, fits: (amount: bigint) => boolean) {
  let low = 0n, high = upper;
  while (low < high) {
    const mid = (low + high + 1n) / 2n;
    if (fits(mid)) low = mid;
    else high = mid - 1n;
  }
  return low;
}

// The same bTokens leave the reserve and the borrower. Check utilization
// *after* burning rounded-up shares. A ceil-rounded 100% is already blocked.
export function positionAmounts(input: PositionInputs) {
  const { collateral, debt, collateralShares, debtShares, poolXlm, xlmPrice, usdcPrice, market } = input;
  const bRate = collateral.data.b_rate, dRate = debt.data.d_rate;
  const owed = payoff(debtShares, dRate);
  const cFactor = BigInt(collateral.config.c_factor), lFactor = BigInt(debt.config.l_factor);
  const metrics = positionMetrics(collateralShares, bRate, owed, cFactor, lFactor, xlmPrice, usdcPrice, market.priceDecimals);
  const total = BigInt(metrics.totalCollateralXlm);
  const borrowed = payoff(collateral.data.d_supply, collateral.data.d_rate);
  const burned = (amount: bigint) => (amount * RATE + bRate - 1n) / bRate;
  const payoutRoom = greatest(total < poolXlm ? total : poolXlm, value => {
    const supplied = (collateral.data.b_supply - burned(value)) * bRate / RATE;
    return borrowed === 0n || borrowed * UNIT <= (UNIT - 1n) * supplied;
  });
  const headroom = greatest(payoutRoom, value => {
    const left = collateralShares - burned(value);
    const effective = (left * bRate / RATE) * cFactor / UNIT * xlmPrice / UNIT;
    if (effective === 0n || effective < input.minCollateral) return false;
    const after = positionMetrics(left, bRate, owed, cFactor, lFactor, xlmPrice, usdcPrice, market.priceDecimals);
    return BigInt(after.healthFactor) >= 10_000_100n;
  });
  return { owed, total, headroom, payoutRoom, healthFactor: metrics.healthFactor };
}

// Project the pinned V2 curve at maximum utilization and its maximum rate
// modifier (10x). The last slope is added after applying the modifier.
function maximumApr(reserve: Reserve) {
  const { r_base, r_one, r_two, r_three, util } = reserve.config;
  check([r_base, r_one, r_two, r_three, util].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) &&
    util > 0 && util < 9_500_000 && reserve.data.ir_mod > 0n && reserve.data.ir_mod <= 10n * UNIT,
    "Unsupported V2 interest parameters.");
  const maximum = 10n * (BigInt(r_base) + BigInt(r_one) + BigInt(r_two)) + BigInt(r_three);
  check(maximum > 0n, "Unsupported zero-rate curve.");
  return maximum;
}

export function evaluatePosition(input: PositionInputs): Inspection {
  const { borrower, market, ledger, asOf, liveUntil, status, collateral, debt, walletUsdc, walletXlm } = input;
  check(marketFor(market.network, market.guard) === market, "Unverified market.");
  const { network, guard, pool, name, proofVersion, collateralAsset, debtAsset, debtIssuer } = market;
  const { owed, total, headroom, payoutRoom, healthFactor } = positionAmounts(input);
  const position: Position = {
    network, guard, pool, name, proofVersion, collateralAsset, debtAsset, debtIssuer,
    borrower, ledger, asOf, liveUntil, poolStatus: status, positionHash: input.positionHash,
    baseFee: String(input.baseFee), cFactor: String(collateral.config.c_factor), lFactor: String(debt.config.l_factor),
    xlmPrice: String(input.xlmPrice), usdcPrice: String(input.usdcPrice), priceTime: input.priceTime,
    collateralShares: String(input.collateralShares), collateral: String(total), bRate: String(collateral.data.b_rate),
    debtShares: String(input.debtShares), debt: String(owed), dRate: String(debt.data.d_rate),
    maxApr: String(maximumApr(debt)), healthFactor, payoutRoom: String(payoutRoom),
    headroom: status !== market.allowedStatus || input.inLiquidation || !collateral.config.enabled ||
      !debt.config.enabled ? null : String(headroom),
    walletUsdc: walletUsdc === null ? null : String(walletUsdc), walletXlm: String(walletXlm),
  };
  // Preserve the existing close proof's zero-USDC invariant. Still show
  // self-repayment coverage for other balances, without offering a request.
  const reason = status !== market.allowedStatus ? `Requests require an active ${market.name} pool (status ${market.allowedStatus}).` :
    !collateral.config.enabled || !debt.config.enabled ? "A required reserve is disabled." :
    input.inLiquidation ? "This position has an active liquidation auction." :
    BigInt(healthFactor) < UNIT ? "This position is below the liquidation threshold." :
    payoutRoom === 0n ? "No XLM is available for payout from this pool." :
    !input.signerAllowed ? "The account needs a different signer or additional signatures." :
    walletUsdc === null ? "An authorized Blend USDC trustline is required." :
    input.hasUsdcBalance || walletUsdc !== 0n ? "This close requires a zero Blend USDC balance." :
    walletXlm < minimumGrossFee(position.baseFee) ? "Insufficient spendable XLM for network fees." : undefined;
  return { state: reason ? "unsupported" : "eligible", reason, borrower, ledger, asOf, poolStatus: status, position };
}
