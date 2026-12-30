// Offline replay of the separate 30 December run. No RPC, wallet or request store.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Address, scValToNative, StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import { archivedRecord } from "../lib/archive.ts";
import { checkSettlement, decodeEntry, verifyDealer } from "../lib/auth.ts";
import { addr, invocation, quoteHash, request } from "../lib/codec.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { confirmedLoan } from "../lib/exit/loan-service.ts";
import { v21 } from "../lib/exit/market.ts";
import { V21_CPU } from "../lib/exit/resources.ts";
import { compareTerms } from "../lib/offer-ranking.ts";
import { decodeCancellation, decodeRecordedClose, settlementEvents, txId, verifyEnvelope } from "../lib/proof.ts";
import { amount, NETWORK, payoff, positive, RATE, USDC, XLM } from "../lib/terms.ts";

const anchor = "c05f7ee6a00ca41fcfce903ac0db3a951f54329d713a0659b5e24bcafbc38141";
const { guard, pool } = v21;
const eq = assert.deepEqual;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const native = v => scValToNative(v);
const hex = bytes => Buffer.from(bytes).toString("hex");
const b64 = v => v.toXdr("base64");
const fmt = n => amount(n).replace(/\.0+$/, "");
const id = a => Address.fromScAddress(a).toString();
function only(rows) {
  eq(rows.length, 1);
  return rows[0];
}

function ledgerTimes(headers) {
  eq(headers.length, 209);
  const chain = new Map();
  let predecessor;
  for (const [i, text] of headers.entries()) {
    const h = xdr.LedgerHeader.fromXdr(text, "base64");
    eq(b64(h), text);
    eq(h.ledgerSeq, 6524760 + i);
    if (i) eq(h.previousLedgerHash.toString(), predecessor);
    predecessor = sha(h.toXdr());
    chain.set(h.ledgerSeq, { time: Number(h.scpValue.closeTime), resultHash: h.txSetResultHash.toString() });
  }
  eq(predecessor, anchor);
  return chain;
}

function committed(raw, ledger, chain) {
  eq(raw.ledger, ledger);
  const record = archivedRecord(raw);
  const { time, resultHash } = chain.get(ledger);
  const set = xdr.TransactionResultSet.fromXdr(raw.resultSetXdr, "base64");
  eq(sha(set.toXdr()), resultHash);
  const result = only(set.results.filter(r => r.transactionHash.toString() === raw.txHash)).result;
  eq(b64(result), raw.resultXdr);
  eq(result.result.type, "txSuccess");
  const tx = new Transaction(record.envelopeXdr, NETWORK);
  eq(txId(tx), raw.txHash);
  eq(tx.toXdr(), raw.envelopeXdr);
  eq(tx.signatures.length, 1);
  verifyEnvelope(tx, tx.source);
  eq(tx.memo.type, "none");
  const operation = only(tx.operations);
  assert(!operation.source && Number(tx.timeBounds.minTime) <= time && time < Number(tx.timeBounds.maxTime));
  if (tx.ledgerBounds) assert(tx.ledgerBounds.minLedger <= ledger && ledger < tx.ledgerBounds.maxLedger);
  const data = record.envelopeXdr.value.tx.ext.value;
  eq(data.resourceFee + BigInt(v21.inclusionBid), BigInt(tx.fee));
  eq([tx.fee, String(result.feeCharged)], [raw.bidStroops, raw.chargedStroops]);
  assert(result.feeCharged > 0n && result.feeCharged <= BigInt(tx.fee));
  const inner = only(result.result.value);
  eq(inner.type, "opInner");
  eq(inner.value.type, operation.type);
  eq(record.resultMetaXdr.type, "v4");
  const meta = record.resultMetaXdr.value;
  const { changes, events } = only(meta.operations);
  const value = meta.sorobanMeta?.returnValue;
  if (operation.type === "invokeHostFunction") {
    eq(inner.value.value.type, "invokeHostFunctionSuccess");
    const success = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue: value });
    eq(sha(success.toXdr()), inner.value.value.value.toString());
  } else {
    eq(operation.type, "extendFootprintTtl");
    eq(inner.value.value.type, "extendFootprintTtlSuccess");
  }
  return { tx, operation, record, time, data, changes, events, value };
}

function checkExtension({ operation, data, changes, events, record }) {
  eq(operation.type, "extendFootprintTtl");
  const { readOnly, readWrite } = data.resources.footprint;
  eq([readWrite.length, events.length], [0, 0]);
  const key = only(readOnly);
  eq(key.type, "contractCode");
  eq(key.value.hash.toString(), v21.guardHash);
  eq(changes.map(c => c.type), ["ledgerEntryState", "ledgerEntryUpdated"]);
  for (const change of changes) {
    eq(change.value.data.type, "ttl");
    eq(change.value.data.value.keyHash.toString(), sha(key.toXdr()));
  }
  eq(changes.map(c => c.value.data.value.liveUntilLedgerSeq), [9599603, 9606845]);
  eq(record.ledger + operation.extendTo, 9606845);
}

function poolRow(rows, name, key) {
  return native(only(rows.filter(r => r.type === "contractData" && id(r.value.contract) === pool &&
    r.value.key.equals(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), addr(key)])))).value.val);
}

function checkOffer(a, c, tx, shares, status, number) {
  const { terms: t, simulation: sim, terminal } = a;
  eq(a.dealerNumber, number);
  eq(a.recordedLedger, number === 1 ? 6524785 : 6524788);
  eq([t.guard, t.pool, t.debtAsset, t.collateralAsset, t.borrower], [guard, pool, USDC, XLM, tx.source]);
  eq(t.cap, c.limits.repaymentCap);
  eq(t.debtShares, shares.debtShares);
  assert(positive(t.payout) <= positive(c.limits.maxPayout));
  eq(a.quoteHash, quoteHash(t));
  assert(t.expiryLedger > c.ledger && t.expiryLedger < 6524968);
  const entry = verifyDealer(decodeEntry(a.entryXdr), t);
  eq(b64(entry), a.entryXdr);
  const call = new Transaction(sim.transaction, NETWORK);
  eq([sim.authMode, sim.useUpgradedAuth, call.signatures.length], ["enforce", true, 0]);
  eq([call.sequence, call.timeBounds.maxTime], [tx.sequence, String(c.limits.expiresAt - 1)]);
  assert(checkSettlement(call, t).equals(entry));
  const r = sim.result;
  eq(r.latestLedger, c.ledger);
  assert(!("error" in r || "restorePreamble" in r));
  const response = only(r.results);
  eq(response.auth, call.operations[0].auth.map(b64));
  eq(hex(native(xdr.ScVal.fromXdr(response.xdr, "base64"))), a.quoteHash);
  const events = r.events.map(text => {
    const d = xdr.DiagnosticEvent.fromXdr(text, "base64");
    assert(d.inSuccessfulContractCall && d.event.type.name === "contract");
    return d.event;
  });
  eq(events.length, 6);
  const paid = settlementEvents(events, t);
  eq(paid.debtSpent, c.debt);
  const settled = only(events.filter(e => StrKey.encodeContract(e.contractId.toBytes()) === guard)).body.value;
  eq(settled.topics.map(native), ["QuoteSettled", xdr.decodeBytes(a.quoteHash, "hex")]);
  eq(native(settled.data), { borrower: t.borrower, dealer: t.dealer, pool, ledger: c.ledger,
    exact_debt_spent: BigInt(c.debt), exact_collateral_payout: BigInt(t.payout) });
  const updates = r.stateChanges.map(change => {
    const key = xdr.LedgerKey.fromXdr(change.key, "base64");
    const row = xdr.LedgerEntry.fromXdr(change.after, "base64").data;
    assert(key.type === "contractData" && row.type === "contractData" &&
      key.value.contract.equals(row.value.contract) && key.value.key.equals(row.value.key));
    eq(change.type, id(row.value.contract) === pool ? "updated" : "created");
    return row;
  });
  eq(updates.length, 4);
  const guardRow = only(updates.filter(x => id(x.value.contract) === guard)).value;
  eq(hex(native(guardRow.key)), a.quoteHash);
  eq(native(guardRow.val), ["Settled"]); // Simulation only, including for the losing offer.
  const dRate = poolRow(updates, "ResData", USDC).d_rate, bRate = poolRow(updates, "ResData", XLM).b_rate;
  eq(payoff(BigInt(t.debtShares), dRate), positive(c.debt));
  const retained = collateralAfter(BigInt(shares.collateralShares), bRate, BigInt(t.payout));
  eq(retained.sharesBurned, paid.burned);
  eq(poolRow(updates, "Positions", tx.source),
    { liabilities: {}, supply: {}, collateral: { 0: BigInt(retained.sharesLeft) } });
  const data = xdr.SorobanTransactionData.fromXdr(r.transactionData, "base64");
  eq(positive(r.minResourceFee), data.resourceFee);
  assert(!data.ext.value?.archivedSorobanEntries.length);
  const reserved = data.resourceFee + V21_CPU.cost;
  const gross = reserved + (reserved + 9n) / 10n + BigInt(v21.inclusionBid);
  assert(gross <= positive(c.limits.maxFee));
  const ranked = { hash: a.quoteHash, payout: t.payout, expiryLedger: t.expiryLedger, outcome: "eligible",
    gross: String(gross), retained: retained.remaining };
  const key = xdr.LedgerKey.fromXdr(terminal.key, "base64");
  const row = xdr.LedgerEntryData.fromXdr(terminal.xdr, "base64");
  eq([terminal.ledger, terminal.state, terminal.lastModifiedLedgerSeq],
    [6524857, status, status === "Settled" ? 6524849 : 6524853]);
  assert(terminal.liveUntilLedgerSeq >= terminal.ledger);
  for (const item of [key, row]) {
    eq(item.type, "contractData");
    eq(item.value.durability.name, "persistent");
    eq([id(item.value.contract), hex(native(item.value.key))], [guard, a.quoteHash]);
  }
  eq(native(row.value.val), [status]);
  return { ranked, dRate, bRate, data };
}

function checkWithdrawal({ tx, operation, value, changes, events }, borrower, remaining) {
  eq(tx.source, borrower);
  const actions = only(native(operation.func.value.args[3]));
  const owner = addr(borrower);
  const root = invocation(pool, "submit", [owner, owner, owner, xdr.ScVal.scvVec([request(3, XLM, actions.amount)])]);
  const auth = only(operation.auth);
  eq(auth.credentials.type, "sorobanCredentialsSourceAccount");
  assert(operation.func.value.equals(root.function.value) && auth.rootInvocation.equals(root));
  eq(events.length, 2);
  const event = (contract, topics) => {
    const row = only(events.filter(e => e.type.name === "contract" &&
      StrKey.encodeContract(e.contractId.toBytes()) === contract)).body.value;
    eq(row.topics.map(native).slice(0, 3), topics);
    return native(row.data);
  };
  const [returned, shares] = event(pool, ["withdraw_collateral", XLM, borrower]);
  eq(event(XLM, ["transfer", pool, borrower]), returned);
  const rows = kind => changes.filter(c => c.type === kind).map(c => c.value.data);
  const before = rows("ledgerEntryState"), after = rows("ledgerEntryUpdated");
  eq(String(shares), remaining.sharesLeft);
  eq(poolRow(before, "Positions", borrower), { collateral: { 0: shares }, liabilities: {}, supply: {} });
  eq(poolRow(before, "ResData", XLM).b_rate, BigInt(remaining.bRate));
  eq(returned, shares * poolRow(after, "ResData", XLM).b_rate / RATE);
  assert(returned >= positive(remaining.remaining) && returned <= actions.amount);
  const empty = { collateral: {}, liabilities: {}, supply: {} };
  eq(native(value), empty);
  eq(poolRow(after, "Positions", borrower), empty);
  return returned;
}

export function verifySettlement(run) {
  eq([run.version, run.network, run.pool, run.guard, run.guardWasm], [1, NETWORK, pool, guard, v21.guardHash]);
  const chain = ledgerTimes(run.headers), t = run.transactions, c = run.comparison;
  eq(Object.keys(t).sort(), ["cancel", "extend", "open", "settle", "withdraw"]);
  const open = committed(t.open, 6524760, chain);
  const extension = committed(t.extend, 6524845, chain);
  const close = committed(t.settle, 6524849, chain);
  const cancel = committed(t.cancel, 6524853, chain);
  const withdrawal = committed(t.withdraw, 6524857, chain);
  const borrower = open.tx.source;
  for (const [i, step] of [open, extension, close, withdrawal].entries()) {
    eq(step.tx.source, borrower);
    eq(BigInt(step.tx.sequence), BigInt(open.tx.sequence) + BigInt(i));
  }
  const recipient = native(open.operation.func.value.args[2]);
  const shares = confirmedLoan({ ...open.record, createdAt: open.time }, borrower, recipient);
  checkExtension(extension);
  eq(c.ledger, 6524846);
  eq(c.asOf, chain.get(c.ledger).time);
  eq(c.limits, { maxPayout: "2521234567", repaymentCap: "1005000000", maxFee: "5000000", expiresAt: 1798649072 });
  eq(run.offers.length, 2);
  const [first, second] = run.offers;
  assert(first.terms.dealer !== second.terms.dealer);
  const loser = checkOffer(first, c, close.tx, shares, "Cancelled", 1);
  const winner = checkOffer(second, c, close.tx, shares, "Settled", 2);
  eq([loser.dRate, loser.bRate], [winner.dRate, winner.bRate]);
  const ranking = a => ({ remaining: a.retained, maxFee: a.gross, tieBreaker: a.hash });
  assert(compareTerms(ranking(winner.ranked), ranking(loser.ranked)) < 0);
  eq(c.ranked, [winner.ranked, loser.ranked]);
  const receipt = decodeRecordedClose(close.record);
  eq([receipt.terms, receipt.quoteHash, receipt.collateral.sharesBefore, receipt.residualDebt, receipt.residualShares],
    [second.terms, second.quoteHash, shares.collateralShares, "0", "0"]);
  eq(b64(checkSettlement(close.tx, receipt.terms)), second.entryXdr);
  eq(close.tx.fee, winner.ranked.gross);
  const actual = close.data.resources, simulated = winner.data.resources;
  eq(actual.instructions, simulated.instructions + V21_CPU.increment);
  eq([actual.diskReadBytes, actual.writeBytes], [simulated.diskReadBytes, simulated.writeBytes]);
  assert(actual.footprint.equals(simulated.footprint));
  const cancellation = decodeCancellation(cancel.record);
  eq([cancellation.terms, cancellation.quoteHash], [first.terms, first.quoteHash]);
  const returned = checkWithdrawal(withdrawal, borrower, receipt.collateral);
  const sum = name => Object.values(t).reduce((total, row) => total + positive(row[name]), 0n);
  assert(sum("bidStroops") <= 10_000_000n && positive(t.extend.bidStroops) <= 1_100_000n &&
    positive(t.cancel.bidStroops) <= 2_900_000n);
  eq(run.summary, {
    depositXLM: fmt(native(open.operation.func.value.args[3])[0].amount),
    principalUSDC: fmt(native(open.operation.func.value.args[3])[1].amount),
    dealer1AskXLM: fmt(first.terms.payout), dealer2AskXLM: fmt(receipt.payout), settledDealer: 2, cancelledDealer: 1,
    repaymentUSDC: fmt(receipt.debtSpent), refundUSDC: fmt(receipt.refund),
    remainingAtSettlementXLM: fmt(receipt.collateral.remaining), withdrawnXLM: fmt(returned),
    debtUSDC: receipt.residualDebt, debtShares: receipt.residualShares, remainingAfterWithdrawalXLM: "0",
    feeBidsXLM: amount(sum("bidStroops")), feesPaidXLM: amount(sum("chargedStroops")),
  });
  return receipt;
}

if (import.meta.main) {
  const bytes = readFileSync(new URL("../public/settlement-6524849.json", import.meta.url));
  eq(sha(bytes), "32dcdbff60485391897c262f91a8952ebd015747c3579426135c812acece0d2a");
  const receipt = verifySettlement(JSON.parse(bytes));
  console.log("Verified L6524849, five transactions, both signed offers at L6524846, one settlement,",
    "one cancellation, zero debt and all remaining collateral withdrawn.", receipt.txHash);
}
