// Synthetic result metadata for isolated tests. No archive bytes, accounts,
// network calls, real wallet keys or production switches are used here.
import {
  Address, hash, nativeToScVal, rpc, scValToNative, SorobanDataBuilder, StrKey, xdr, type Transaction,
} from "@stellar/stellar-sdk";
import { expectedTree, validateAuth, verifyDealer } from "../lib/auth.ts";
import { accountKeys, quoteKey } from "../lib/chain.ts";
import { discoveryKeys } from "../lib/exit/discovery.ts";
import { marketFor, requestMarket, type BlendMarket } from "../lib/exit/market.ts";
import { loanCall, loanFootprint, LOAN_COLLATERAL, LOAN_WINDOW } from "../lib/exit/test-loan.ts";
import { addr, quoteHash, quoteValue } from "../lib/codec.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { txId } from "../lib/proof.ts";
import { check, payoff, PRINCIPAL, type Terms, USDC, XLM } from "../lib/terms.ts";
import type { Simulation } from "../lib/exit/network.ts";
import type { Position } from "../lib/exit/types.ts";

const symbol = xdr.ScVal.scvSymbol;
const vec = xdr.ScVal.scvVec;
const int = (v: bigint) => nativeToScVal(v, { type: "i128" });
const ext = xdr.ExtensionPoint.v0();
const digest = (t: Terms) => xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(t), "hex"));
const fields = (data: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(Object.keys(data).sort().map(key => new xdr.ScMapEntry({ key: symbol(key), val: data[key] })));

function termsOf(tx: Transaction) {
  const op = tx.operations[0];
  check(op.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" &&
    op.func.invokeContract.functionName.toString() === "execute_close", "Unexpected fixture operation.");
  const [encoded] = op.func.invokeContract.args, q = scValToNative(encoded);
  const t: Terms = {
    guard: Address.fromScAddress(op.func.invokeContract.contractAddress).toString(), pool: q.pool,
    dealer: q.dealer, borrower: q.borrower, debtAsset: q.debt_asset, collateralAsset: q.collateral_asset,
    debtShares: String(q.expected_debt_shares), cap: String(q.max_repay_amount),
    payout: String(q.agreed_collateral_payout), expiryLedger: q.expiry_ledger, nonce: String(q.nonce),
  };
  check(quoteValue(t).equals(encoded), "Incorrect guard call.");
  return { t, auth: op.auth ?? [] };
}

export function simulation(tx: Transaction, ledger: number, mode: "record" | "enforce",
  nonce: bigint, defaultFee: number, instructions: number, dealerFees?: ReadonlyMap<string, number>): Simulation {
  const { t, auth } = termsOf(tx);
  const fee = dealerFees?.get(t.dealer) ?? defaultFee;
  const source = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: expectedTree(t, "borrower"),
  });
  const dealer = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({
      address: new Address(t.dealer).toScAddress(), nonce, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
    })), rootInvocation: expectedTree(t, "dealer"),
  });
  if (mode === "record") check(auth.length === 0, "Recording an already authorized call.");
  else verifyDealer(validateAuth(auth, t), t);
  const authorization = mode === "record" ? dealer : validateAuth(auth, t);
  check(authorization.credentials.type === "sorobanCredentialsAddressV2", "Expected dealer.");
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(t.dealer).toScAddress(), durability: xdr.ContractDataDurability.temporary,
    key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: authorization.credentials.value.nonce })),
  }));
  const market = marketFor(tx.networkPassphrase, t.guard);
  const k = discoveryKeys(t.borrower, market);
  const readOnly = [k.guard, k.usdc, k.auction, k.reserves[1], k.reserves[3], k.pool, k.xlm,
    ...[market.guardHash, market.poolHash].map(hash => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })))];
  const readWrite = [...accountKeys(t.dealer), key, quoteKey(t), k.usdcBalance, k.position,
    k.reserves[0], k.reserves[2], k.xlmBalance];
  const data = new SorobanDataBuilder().setResources(instructions, 8192, 1024)
    .setFootprint(readOnly, readWrite).setResourceFee(fee);
  return { id: "local", _parsed: true, events: [], latestLedger: ledger, transactionData: data,
    minResourceFee: String(fee), result: { retval: digest(t), auth: mode === "record" ? [source, dealer] : [] } };
}

function event(id: string, topics: xdr.ScVal[], data: xdr.ScVal) {
  return new xdr.ContractEvent({
    ext, contractId: xdr.ContractId.fromXdrObject(StrKey.decodeContract(id)), type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  });
}
function position(m: BlendMarket, shares: bigint, debt: bigint) {
  const one = (index: number, amount: bigint) => xdr.ScVal.scvMap(amount ? [
    new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(index), val: int(amount) }),
  ] : []);
  return fields({ collateral: one(m.collateralIndex, shares), liabilities: one(m.debtIndex, debt), supply: one(0, 0n) });
}
export function localPosition(p: Position) {
  return position(requestMarket(p), BigInt(p.collateralShares), BigInt(p.debtShares)).toXdr("base64");
}

export function finalized(tx: Transaction, p: Position): rpc.Api.GetSuccessfulTransactionResponse {
  const { t } = termsOf(tx);
  const market = requestMarket(p);
  check(market.guard === t.guard && market.pool === t.pool, "Fixture market mismatch.");
  const ledger = p.ledger + 1, returnValue = digest(t);
  const cap = BigInt(t.cap), payout = BigInt(t.payout), shares = BigInt(t.debtShares);
  const bRate = BigInt(p.bRate), dRate = BigInt(p.dRate) + 10_000n;
  const spent = payoff(shares, dRate);
  const left = collateralAfter(BigInt(p.collateralShares), bRate, payout);
  const pool = addr(market.pool), buyer = addr(t.dealer), owner = addr(t.borrower);
  const events = [
    event(USDC, [symbol("transfer"), buyer, pool], int(cap)),
    event(USDC, [symbol("transfer"), pool, buyer], int(cap - spent)),
    event(market.pool, [symbol("repay"), addr(USDC), owner], vec([int(spent), int(shares)])),
    event(XLM, [symbol("transfer"), pool, buyer], int(payout)),
    event(market.pool, [symbol("withdraw_collateral"), addr(XLM), owner], vec([int(payout), int(BigInt(left.sharesBurned))])),
    event(market.guard, [symbol("QuoteSettled"), returnValue], fields({ pool, borrower: owner, dealer: buyer,
      exact_debt_spent: int(spent), exact_collateral_payout: int(payout), ledger: xdr.ScVal.scvU32(ledger) })),
  ];
  const change = (id: string, key: xdr.ScVal, val: xdr.ScVal) => new xdr.LedgerEntry({
    lastModifiedLedgerSeq: ledger, ext: xdr.LedgerEntryExt.v0(),
    data: xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
      ext, contract: new Address(id).toScAddress(), key, durability: xdr.ContractDataDurability.persistent, val,
    })),
  });
  const key = vec([symbol("Positions"), owner]), c = xdr.LedgerEntryChange;
  const changes = [
    c.ledgerEntryCreated(change(market.guard, returnValue, vec([symbol("Settled")]))),
    c.ledgerEntryState(change(market.pool, key, position(market, BigInt(p.collateralShares), shares))),
    c.ledgerEntryUpdated(change(market.pool, key, position(market, BigInt(left.sharesLeft), 0n))),
    c.ledgerEntryUpdated(change(market.pool, vec([symbol("ResData"), addr(XLM)]), fields({ b_rate: int(bRate) }))),
    c.ledgerEntryUpdated(change(market.pool, vec([symbol("ResData"), addr(USDC)]), fields({ d_rate: int(dRate) }))),
  ];
  return finalizedOperation(tx, p, ledger, events, returnValue, changes);
}

export function fixtureLoan(borrower: string, recipient: string, time: number) {
  const { reads, writes } = loanFootprint(borrower, recipient);
  const data = new SorobanDataBuilder().setResources(5_700_000, 0, 2048)
    .setFootprint(reads, writes).setResourceFee(240_000).build();
  return loanCall(borrower, recipient, "55554", time + LOAN_WINDOW).setSorobanData(data).build();
}

export function finalizedLoan(tx: Transaction, recipient: string, p: Position) {
  const m = requestMarket(p), owner = addr(p.borrower), pool = addr(m.pool);
  const collateral = BigInt(p.collateralShares), debt = BigInt(p.debtShares);
  return finalizedOperation(tx, p, p.ledger, [
    event(m.pool, [symbol("supply_collateral"), addr(XLM), owner], vec([int(LOAN_COLLATERAL), int(collateral)])),
    event(m.pool, [symbol("borrow"), addr(USDC), owner], vec([int(PRINCIPAL), int(debt)])),
    event(XLM, [symbol("transfer"), owner, pool], int(LOAN_COLLATERAL)),
    event(USDC, [symbol("transfer"), pool, addr(recipient)], int(PRINCIPAL)),
  ], position(m, collateral, debt), []);
}

function finalizedOperation(tx: Transaction, p: Position, ledger: number, events: xdr.ContractEvent[],
  returnValue: xdr.ScVal, changes: xdr.LedgerEntryChange[]): rpc.Api.GetSuccessfulTransactionResponse {
  const owner = addr(p.borrower);
  const feeEvent = (stage: xdr.TransactionEventStage, value: bigint) =>
    new xdr.TransactionEvent({ stage, event: event(XLM, [symbol("fee"), owner], int(value)) });
  const stage = xdr.TransactionEventStage, refund = 5000n;
  const resultMetaXdr = xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
    ext, txChangesBefore: [], txChangesAfter: [], diagnosticEvents: [],
    operations: [new xdr.OperationMetaV2({ ext, events, changes })],
    sorobanMeta: new xdr.SorobanTransactionMetaV2({ ext: xdr.SorobanTransactionMetaExt.v0(), returnValue }),
    events: [feeEvent(stage.transactionEventStageBeforeAllTxs, BigInt(tx.fee)),
      feeEvent(stage.transactionEventStageAfterTx, -refund)],
  }));
  const commitment = hash(new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue }).toXdr());
  const resultXdr = new xdr.TransactionResult({
    ext: xdr.TransactionResultExt.v0(), feeCharged: BigInt(tx.fee) - refund,
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(
      xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(commitment)))]),
  });
  return { status: rpc.Api.GetTransactionStatus.SUCCESS, txHash: txId(tx), ledger, latestLedger: ledger,
    createdAt: p.asOf + 1, latestLedgerCloseTime: p.asOf + 1, oldestLedger: 1, oldestLedgerCloseTime: 1,
    applicationOrder: 1, feeBump: false, envelopeXdr: tx.toEnvelope(), resultXdr, resultMetaXdr,
    events: { transactionEventsXdr: [], contractEventsXdr: [] } };
}
