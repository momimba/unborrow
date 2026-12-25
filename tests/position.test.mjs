import assert from "node:assert/strict";
import test from "node:test";
import { Asset, nativeToScVal, Transaction, xdr } from "@stellar/stellar-sdk";
import control from "../records/sandbox/gate2-control.json" with { type: "json" };
import tight from "../records/sandbox/tight.json" with { type: "json" };
import { unchanged } from "../lib/chain.ts";
import { addr, invocation, request } from "../lib/codec.ts";
import { verifySwap } from "../lib/market.ts";
import { receipt } from "../lib/receipts.ts";
import { positionMetrics } from "../lib/sandbox.ts";
import {
  DEPOSIT, ISSUER, NETWORK, PAYOUT, payoff, POOL, POOL_WASM, RATE, SANDBOX_DEPOSIT, USDC, usd, XLM,
} from "../lib/terms.ts";
import { healthError, withdrawalResult } from "../lib/withdrawal.ts";

const { before, after, observations } = tight;
const diagnostic = text => xdr.DiagnosticEvent.fromXdr(text, "base64");

test("Gate 2 control allowed a single borrower withdrawal without changing debt or moving funds", () => {
  const { simulation, borrower } = control;
  const tx = new Transaction(simulation.envelopeXdr, NETWORK);
  const a = addr(borrower);
  const args = [a, a, a, xdr.ScVal.scvVec([request(3, XLM, PAYOUT)])];
  assert.equal(control.deposit, String(DEPOSIT));
  assert.equal(control.before.borrower.usdc, "0");
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.source, borrower);
  assert.equal(tx.signatures.length, 0);
  const expected = invocation(POOL, "submit", args);
  assert(tx.operations[0].func.invokeContract.equals(expected.function.contractFn));
  assert(tx.operations[0].auth[0].rootInvocation.equals(expected));
  assert.equal(tx.operations[0].auth[0].credentials.type, "sorobanCredentialsSourceAccount");
  assert.equal(simulation.status, "ALLOWED");
  assert.equal(simulation.ledger, 6351505);
  assert.equal(diagnostic(simulation.withdrawalXdr).inSuccessfulContractCall, true);
  assert.equal(simulation.returnedPosition.liabilities[3], control.before.debtShares);
  assert.equal(BigInt(simulation.returnedPosition.collateral[0]) + BigInt(simulation.simulatedShares),
    BigInt(control.before.collateralShares));
  unchanged(control.before, control.after);
});

test("a full-payout health rejection is distinct from an oversized request that Blend clipped", () => {
  assert.equal(before.poolWasm, POOL_WASM);
  assert.equal(before.loan.depositXlm, String(SANDBOX_DEPOSIT));
  assert.equal(before.walletUsdc, "0");
  assert.equal(before.ledger, 6351601);
  assert.equal(before.payout.coverage, "WITHIN_TOTAL_COLLATERAL");
  assert.equal(before.payout.requestedXlm, String(PAYOUT));
  assert.equal(before.payout.simulatedXlm, String(PAYOUT));
  assert.equal(before.comparison.coverage, "EXCEEDS_TOTAL_COLLATERAL");
  assert.equal(before.comparison.simulatedXlm, before.metrics.totalCollateralXlm);
  for (const probe of [before.payout, before.comparison]) {
    const events = [diagnostic(probe.withdrawalXdr), diagnostic(probe.error.diagnosticXdr)];
    const failure = { events, latestLedger: before.ledger, error: probe.error.message };
    const observed = withdrawalResult(failure, before.borrower, BigInt(probe.requestedXlm),
      BigInt(before.collateralShares), BigInt(before.bRate));
    assert.deepEqual({ ...probe, ...observed }, probe);
    assert.equal(observed.status, "REJECTED");
    assert.equal(observed.error.name, "InvalidHf");
    assert.equal(observed.error.code, 1205);
    assert.throws(() => healthError({ ...failure, events: [events[0]] }));
    for (const error of ["Error(Auth, InvalidAction)", "HostError: Error(Contract, #1210)",
      "HostError: Error(Contract, #1200)", "Timeout #1205"]) {
      assert.throws(() => healthError({ ...failure, error }));
    }
    const wrong = diagnostic(probe.error.diagnosticXdr);
    wrong.event.contractId = xdr.ContractEvent.fromXdr(before.market.transfersXdr[1], "base64").contractId;
    assert.throws(() => healthError({ ...failure, events: [wrong] }));
  }
});

test("exact-output transfer events identify the Blend reserve by SAC and issuer even with a second USDC", () => {
  const { market, debtAsset, comparison } = before;
  assert.equal(usd.contractId(NETWORK), USDC);
  assert.equal(debtAsset.contract, USDC);
  assert.equal(debtAsset.reserveIndex, 3);
  assert.equal(debtAsset.issuer, ISSUER);
  assert.equal(market.status, "EXECUTABLE");
  assert.equal(market.quoteLedger, before.ledger);
  assert.equal(market.simulationLedger, before.ledger);
  assert.deepEqual(market.path, [XLM, USDC]);
  assert.equal(market.xlmIn, comparison.requestedXlm);
  assert.equal(market.usdcOut, before.accruedDebt);
  assert.equal(market.usdcOut, String(payoff(BigInt(before.debtShares), BigInt(before.dRate))));
  const transfers = market.transfersXdr.map(s => xdr.ContractEvent.fromXdr(s, "base64"));
  const input = BigInt(market.xlmIn), debt = BigInt(market.usdcOut);
  const verify = () => verifySwap(transfers, before.borrower, input, debt);
  assert.equal(verify().pair, market.pair);
  assert.throws(() => verifySwap(transfers, before.borrower, input, debt + 1n));
  const other = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
  assert.notEqual(other.contractId(NETWORK), USDC);
  const receive = transfers[1];
  receive.body.value.topics[3] = nativeToScVal("USDC:" + other.getIssuer(), { type: "string" });
  assert.throws(verify, /swap path/);
  receive.body.value.topics[3] = nativeToScVal("USDC:" + ISSUER, { type: "string" });
  assert.equal(verify().pair, market.pair);
  receive.contractId = addr(other.contractId(NETWORK)).address.contractId;
  assert.throws(verify, /swap path/);
});

test("reserve indexes, risk parameters and oracle use their respective integer scales", () => {
  const { metrics: m, oracle: o } = before;
  const metrics = positionMetrics(BigInt(before.collateralShares), BigInt(before.bRate), BigInt(before.accruedDebt),
    BigInt(m.cFactor), BigInt(m.lFactor), BigInt(o.xlm), BigInt(o.usdc), o.decimals);
  assert.deepEqual(metrics, m);
  assert.equal(metrics.healthFactor, "10234353");
  assert.equal(metrics.ltvPpm, "835421");
  assert.equal(metrics.illustrativeOracleXlm, "2380952467");
  const huge = 900719925474099300001n;
  const sample = positionMetrics(huge, RATE, huge, 10000000n, 10000000n, 30000000000000n, 10000000000000n, 13);
  assert.equal(sample.healthScale, "10000000000000");
  assert.equal(sample.healthFactor, "30000000000000");
  assert.equal(sample.illustrativeOracleXlm, String((huge + 2n) / 3n));
});

test("one position links opening, simulation, actual accrual, both wallet deltas and finalized XDR", async () => {
  const r = await receipt(after.txHash, true);
  assert.equal(r.quoteHash, tight.quoteHash);
  assert.equal(r.terms.borrower, before.borrower);
  assert.equal(r.terms.dealer, before.dealer);
  assert.equal(r.terms.debtShares, before.debtShares);
  assert.equal(r.collateral.sharesBefore, before.collateralShares);
  assert.equal(r.collateral.sharesLeft, observations.after.collateralShares);
  assert.equal(r.collateral.remaining, after.remainingCollateral);
  assert.equal(r.payout, before.payout.requestedXlm);
  assert.equal(r.debtSpent, after.debtAtExecution);
  assert.equal(r.refund, after.refund);
  assert.equal(r.residualShares, "0");
  assert.equal(observations.after.borrower.usdc, "0");
  assert.equal(observations.after.debtShares, "0");
  assert.equal(observations.signedAt.debt, after.debtAtSign);
  assert.equal(observations.signedAt.ledger, after.signedLedger);
  assert.equal(observations.before.ledger, after.reviewLedger);
  assert.equal(observations.before.debt, after.debtAtReview);
  assert(before.loan.ledger <= before.ledger && before.ledger <= after.signedLedger);
  assert(after.signedLedger < after.reviewLedger && observations.simulationLedger < r.ledger);
  assert(BigInt(after.debtAtReview) > BigInt(after.debtAtSign));
  assert(BigInt(r.debtSpent) >= BigInt(after.debtAtReview));
  unchanged(observations.atDraft, observations.signedAt);
  unchanged(observations.signedAt, observations.before);
  const { before: start, after: end } = observations;
  assert.equal(BigInt(start.dealer.usdc) - BigInt(end.dealer.usdc), BigInt(r.debtSpent));
  assert.equal(BigInt(end.dealer.xlm) - BigInt(start.dealer.xlm), BigInt(r.payout));
  assert.equal(BigInt(start.borrower.xlm) - BigInt(end.borrower.xlm), BigInt(r.fee));
  assert.deepEqual(r.networkFee, after.networkFee);
});
