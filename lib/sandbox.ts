import { Account, Contract, scValToNative, StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import { openLoanArgs } from "./auth.ts";
import { builder, readPosition, server, simulate, unchanged } from "./chain.ts";
import { addr, invocation } from "./codec.ts";
import { exactOutput } from "./market.ts";
import { txId, verifyEnvelope } from "./proof.ts";
import {
  type Balances, check, ISSUER, NETWORK, POOL, POOL_WASM, PRINCIPAL, type Proof, type Quote, RATE, RPC_URL,
  SANDBOX_DEPOSIT, type Snapshot, USDC, USDC_UNIT, XLM, XLM_UNIT,
} from "./terms.ts";
import { withdraw, withdrawalResult } from "./withdrawal.ts";

const ORACLE = "CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI";
const FACTOR = 10n ** 7n; // Blend c_factor and l_factor, independent of reserve rates.
const ceil = (value: bigint, unit: bigint) => (value + unit - 1n) / unit;

export async function prices(borrower: string) {
  function read(contract: string, method: string, ...args: xdr.ScVal[]) {
    const tx = builder(new Account(borrower, "0")).addOperation(new Contract(contract).call(method, ...args))
      .setTimeout(0).build();
    return simulate(tx, "record");
  }
  const asset = (id: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), addr(id)]);
  const rows = await Promise.all([
    read(POOL, "get_config"), read(ORACLE, "decimals"),
    read(ORACLE, "lastprice", asset(XLM)), read(ORACLE, "lastprice", asset(USDC)),
  ]);
  const [config, decimals, collateral, debt] = rows.map(r => scValToNative(r.result.retval));
  check(config.status === 0 && config.oracle === ORACLE && Number.isInteger(decimals) && decimals >= 0 && decimals <= 38 &&
    typeof collateral?.price === "bigint" && collateral.price > 0n && typeof debt?.price === "bigint" && debt.price > 0n,
    "Unexpected Blend price source or precision.");
  return {
    ledgers: rows.map(r => r.latestLedger), oracle: ORACLE, decimals: decimals as number,
    xlm: String(collateral.price), usdc: String(debt.price),
    xlmTimestamp: String(collateral.timestamp), usdcTimestamp: String(debt.timestamp),
  };
}

// Follow Blend V2's order of rounding at each conversion. Health is scaled
// to the oracle's decimals. Only its ratio of prices enters the illustration.
export function positionMetrics(shares: bigint, bRate: bigint, debt: bigint, cFactor: bigint, lFactor: bigint,
  xlmPrice: bigint, usdcPrice: bigint, oracleDecimals: number) {
  check(shares > 0n && bRate > 0n && debt > 0n && cFactor > 0n && cFactor <= FACTOR &&
    lFactor > 0n && lFactor <= FACTOR && xlmPrice > 0n && usdcPrice > 0n, "Invalid Blend position data.");
  const collateral = shares * bRate / RATE;
  const effectiveCollateral = (collateral * cFactor / FACTOR) * xlmPrice / XLM_UNIT;
  const effectiveDebt = ceil(ceil(debt * FACTOR, lFactor) * usdcPrice, USDC_UNIT);
  const scalar = 10n ** BigInt(oracleDecimals);
  return {
    totalCollateralXlm: String(collateral), cFactor: String(cFactor), lFactor: String(lFactor),
    factorScale: String(FACTOR), indexScale: String(RATE), healthScale: String(scalar),
    healthFactor: String(effectiveCollateral * scalar / effectiveDebt),
    ltvPpm: String(debt * usdcPrice * XLM_UNIT * 1_000_000n / (collateral * xlmPrice * USDC_UNIT)),
    illustrativeOracleXlm: String(ceil(debt * usdcPrice * XLM_UNIT, xlmPrice * USDC_UNIT)),
  };
}

type Request = { atDraft?: Snapshot; terms: Pick<Quote["terms"], "borrower" | "dealer" | "payout"> };

async function opening(loanHash: string, q: Request, recipient: string) {
  const { borrower } = q.terms;
  const record = await server.getTransaction(loanHash);
  check(record.status === "SUCCESS" && record.resultXdr.result.type === "txSuccess" &&
    record.resultMetaXdr.type === "v4" && !record.feeBump, "Sandbox loan is not finalized.");
  const tx = new Transaction(record.envelopeXdr, NETWORK);
  const op = tx.operations[0];
  const expected = invocation(POOL, "submit", openLoanArgs(borrower, recipient, SANDBOX_DEPOSIT)).function;
  verifyEnvelope(tx, borrower);
  check(txId(tx) === loanHash && tx.source === borrower && tx.operations.length === 1 &&
    op.type === "invokeHostFunction" && !op.source && op.func.type === "hostFunctionTypeInvokeContract" &&
    expected.type === "sorobanAuthorizedFunctionTypeContractFn" && op.func.invokeContract.equals(expected.contractFn) &&
    q.atDraft && record.ledger <= q.atDraft.ledger &&
    record.resultMetaXdr.value.sorobanMeta?.returnValue?.toXdr("base64") === q.atDraft.positionXdr,
    "Sandbox loan and quoted Blend position differ.");
  const transfers = record.resultMetaXdr.value.operations[0].events.filter(e => e.contractId &&
    StrKey.encodeContract(e.contractId.toBytes()) === USDC && scValToNative(e.body.value.topics[0]) === "transfer");
  check(transfers.length === 1 && transfers[0].body.value.topics[1].equals(addr(POOL)) &&
    transfers[0].body.value.topics[2].equals(addr(recipient)) && scValToNative(transfers[0].body.value.data) === PRINCIPAL,
    "Unexpected Sandbox loan recipient or amount.");
  return { txHash: loanHash, ledger: record.ledger, depositXlm: String(SANDBOX_DEPOSIT), principalUsdc: String(PRINCIPAL) };
}

export type MeasuredPosition = Awaited<ReturnType<typeof readPosition>> & { oracle: Awaited<ReturnType<typeof prices>> };

export async function compareWithdrawals(loanHash: string, quotes: Request[], recipient: string,
  measured?: MeasuredPosition) {
  const [loan, probes] = await Promise.all([
    opening(loanHash, quotes[0], recipient), withdrawalProbes(quotes, measured),
  ]);
  return probes.map(probe => ({ ...probe, loan }));
}

async function withdrawalProbes(quotes: Request[], measured?: MeasuredPosition) {
  const [first, secondDealer] = quotes;
  const { borrower, dealer } = first.terms;
  const source = measured?.source(borrower) ?? await server.getAccount(borrower);
  // Share the loan, oracle and swap reads. Probe each actual payout separately.
  // Discard mixed observations rather than calling an old quote a full payoff.
  for (let attempt = 0; attempt < 5; attempt++) {
    const sample = attempt === 0 ? measured : undefined;
    const loan = sample ? Promise.resolve(sample) : readPosition(borrower, dealer, secondDealer.terms.dealer);
    const [position, oracle, payouts, market] = await Promise.all([
      loan, sample?.oracle ?? prices(borrower),
      Promise.all(quotes.map(q => withdraw(source, BigInt(q.terms.payout)))),
      loan.then(p => exactOutput(source, BigInt(p.observation.debt)).catch(() => ({
        status: "UNKNOWN" as const, reason: "No verified direct Soroswap Testnet quote.",
      }))),
    ]);
    const { observation: state, cFactor, lFactor } = position;
    for (const q of quotes) {
      check(q.atDraft && q.atDraft.borrower.usdc === "0", "Expected a zero-USDC Sandbox borrower.");
      unchanged(q.atDraft, position.forDealer(q.terms.dealer));
    }
    const { ledger } = state;
    if (oracle.ledgers.some(l => l !== ledger) || payouts.some(r => r.latestLedger !== ledger)) continue;
    const shares = BigInt(state.collateralShares);
    const bRate = BigInt(state.bRate);
    const debt = BigInt(state.debt);
    const metrics = positionMetrics(shares, bRate, debt, cFactor, lFactor,
      BigInt(oracle.xlm), BigInt(oracle.usdc), oracle.decimals);
    if (market.status === "EXECUTABLE" && (market.quoteLedger !== ledger || market.simulationLedger !== ledger)) continue;
    const comparison = market.status === "EXECUTABLE" ? market.xlmIn : metrics.illustrativeOracleXlm;
    const second = await withdraw(source, BigInt(comparison));
    if (second.latestLedger !== ledger) continue;
    return quotes.map((q, i) => ({
      rpc: RPC_URL, pool: POOL, poolWasm: POOL_WASM, borrower, dealer: q.terms.dealer, ledger,
      debtAsset: { contract: USDC, issuer: ISSUER, code: "USDC", reserveIndex: 3, unit: String(USDC_UNIT) },
      collateralAsset: { contract: XLM, reserveIndex: 0, unit: String(XLM_UNIT) },
      walletUsdc: state.borrower.usdc, accruedDebt: state.debt, debtShares: state.debtShares, dRate: state.dRate,
      collateralShares: state.collateralShares, bRate: state.bRate, metrics, oracle, market,
      method: "submit", request: "WithdrawCollateral", requestType: 3, authMode: "enforce",
      payout: withdrawalResult(payouts[i], borrower, BigInt(q.terms.payout), shares, bRate),
      comparison: {
        basis: market.status === "EXECUTABLE" ? "EXACT_OUTPUT" as const : "ILLUSTRATIVE_ORACLE" as const,
        ...withdrawalResult(second, borrower, BigInt(comparison), shares, bRate),
      },
    }));
  }
  throw new Error("Could not align the Sandbox withdrawal simulations with the live debt.");
}

export function sandboxSettlement(q: Quote, proof: Proof) {
  const before = q.sandbox?.before;
  check(before && q.signedAt && q.before && q.atDraft && proof.collateral &&
    before.ledger <= q.signedAt.ledger && before.debtShares === q.terms.debtShares &&
    proof.collateral.sharesBefore === before.collateralShares &&
    proof.collateral.sharesLeft === proof.after.collateralShares && proof.networkFee.payer === before.borrower,
    "The settlement did not match the probed position.");
  unchanged(q.atDraft, q.signedAt);
  unchanged(q.signedAt, q.before);
  return {
    txHash: proof.txHash, ledger: proof.ledger, signedLedger: q.signedAt.ledger, debtAtSign: q.signedAt.debt,
    reviewLedger: q.before.ledger, debtAtReview: q.before.debt, debtAtExecution: proof.debtSpent,
    refund: proof.refund, dealerPayout: proof.payout, remainingCollateral: proof.collateral.remaining,
    residualDebt: proof.after.debt, residualShares: proof.after.debtShares, walletUsdc: proof.after.borrower.usdc,
    networkFee: proof.networkFee,
  };
}

export type SandboxProof = {
  before: Awaited<ReturnType<typeof compareWithdrawals>>[number];
  competition?: { recipient: string; otherId: string; otherDealer: string; otherBalances: Balances };
  warm?: { opened: Snapshot };
  after?: ReturnType<typeof sandboxSettlement>;
};
