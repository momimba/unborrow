// Public Testnet replay. No RPC client, coordinator, wallet or local session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Address, Keypair, StrKey, Transaction, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { checkCancellation, checkSettlement, decodeEntry, verifyDealer } from "../lib/auth.ts";
import { addr, invocation, quoteHash, request } from "../lib/codec.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { compareTerms } from "../lib/offer-ranking.ts";
import { v21 } from "../lib/exit/market.ts";
import { amount, NETWORK, payoff, positive, USDC, XLM } from "../lib/terms.ts";

const { guard, pool } = v21;
const FIRST = 6483853, LAST = 6484510;
const anchor = "22c64ec60b15b98ada4e4e8e79c2175c629f92427b428a482e1fed88d961dc27";
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const rounds = Array.from({ length: 15 }, (_, i) => String(i + 1).padStart(2, "0"));
const eq = assert.deepEqual;
const native = v => scValToNative(v);
const hex = b => Buffer.from(b).toString("hex");
const id = address => Address.fromScAddress(address).toString();
const b64 = x => x.toXdr("base64");
const time = h => Number(h.scpValue.closeTime);

function one(values) {
  assert.equal(values.length, 1, "Missing or ambiguous record");
  return values[0];
}

function decode(type, text) {
  const value = xdr[type].fromXdr(text, "base64");
  assert(b64(value) === text, "Non-canonical XDR");
  return value;
}

export function publishedSeries() {
  const bytes = readFileSync("docs/evidence/rfq-v21.json");
  eq(digest(bytes), "1365561937fb0b9740039527d4a6d05c8b10ed90e016ae8aeb33d76a6d9b14d2");
  const series = JSON.parse(bytes);
  eq([series.guard, series.pool, series.guardWasm], [guard, pool, v21.guardHash]);
  eq(series.network, "Stellar Testnet");
  eq(series.rounds.length, rounds.length);
  eq(new Set(series.dealers).size, 2);
  return series;
}

export function headersOf(headers) {
  eq(headers.length, LAST - FIRST + 1);
  const chain = new Map();
  let prev;
  for (const [i, text] of headers.entries()) {
    const h = decode("LedgerHeader", text);
    eq(h.ledgerSeq, FIRST + i);
    if (prev) {
      eq(h.previousLedgerHash.toString(), digest(prev.toXdr()));
      assert(time(h) > time(prev));
    }
    chain.set(h.ledgerSeq, h);
    prev = h;
  }
  eq(digest(prev.toXdr()), anchor);
  return chain;
}

function committed(raw, expectedHash, chain) {
  const { ledger, txHash } = raw;
  eq(raw.status, "SUCCESS");
  eq(txHash, expectedHash);
  const h = chain.get(ledger);
  const set = decode("TransactionResultSet", raw.resultSetXdr);
  eq(digest(set.toXdr()), h.txSetResultHash.toString());
  const proof = one(set.results.filter(pair => pair.transactionHash.toString() === txHash));
  eq(b64(proof.result), raw.resultXdr);
  const tx = new Transaction(raw.envelopeXdr, NETWORK);
  eq(tx.toXdr(), raw.envelopeXdr);
  eq(hex(tx.hash()), txHash);
  const key = Keypair.fromPublicKey(tx.source), sig = one(tx.signatures);
  eq(hex(sig.hint.toBytes()), hex(key.signatureHint()));
  assert(key.verify(tx.hash(), sig.signature.toBytes()), "Bad envelope signature");
  assert(tx.memo.type === "none" && !one(tx.operations).source);
  assert(Number(tx.timeBounds.minTime) <= time(h) && time(h) < Number(tx.timeBounds.maxTime));
  if (tx.ledgerBounds) assert(tx.ledgerBounds.minLedger <= ledger && ledger < tx.ledgerBounds.maxLedger);
  const { feeCharged: fee, result } = proof.result;
  const data = tx.toEnvelope().value.tx.ext.value;
  eq(BigInt(tx.fee), data.resourceFee + 1000n);
  assert(fee > 0n && fee <= BigInt(tx.fee));
  eq(result.type, "txSuccess");
  const op = one(result.value);
  eq(op.type, "opInner");
  eq(op.value.type, "invokeHostFunction");
  eq(op.value.value.type, "invokeHostFunctionSuccess");
  const success = decode("InvokeHostFunctionSuccessPreImage", raw.successPreimageXdr);
  eq(digest(success.toXdr()), op.value.value.value.toString());
  return { tx, fee, ledger, events: success.events, value: native(success.returnValue) };
}

function event(events, contract, name, ...topics) {
  const matches = events.filter(e => {
    if (e.type.name !== "contract" || !e.contractId || StrKey.encodeContract(e.contractId.toBytes()) !== contract) return false;
    const values = e.body.value.topics.map(native);
    return values[0] === name && topics.every((topic, i) => typeof topic === "string" ?
      values[i + 1] === topic : values[i + 1] instanceof Uint8Array && hex(values[i + 1]) === hex(topic));
  });
  return native(one(matches).body.value.data);
}

function checkTerminal(transaction, record, auth, state, exit) {
  const { terms, quote } = auth, { ledger, value } = transaction;
  eq(hex(value), quote);
  assert(ledger <= terms.expiryLedger && terms.expiryLedger < LAST, "Quote has not expired at the checkpoint");
  const t = record.terminal;
  assert(t.ledger >= exit && t.ledger <= LAST && t.liveUntilLedgerSeq >= t.ledger);
  eq(t.lastModifiedLedgerSeq, ledger);
  const key = decode("LedgerKey", t.key);
  const row = decode("LedgerEntryData", t.xdr);
  eq(key.type, "contractData");
  eq(row.type, "contractData");
  eq(id(key.value.contract), guard);
  assert(key.value.contract.equals(row.value.contract) && key.value.key.equals(row.value.key));
  eq(key.value.durability.name, "persistent");
  eq(row.value.durability.name, "persistent");
  eq(hex(native(row.value.key)), quote);
  eq(native(row.value.val), [state]);
}

function poolSubmit(tx, borrower, to, actions, children) {
  eq(tx.source, borrower);
  const op = one(tx.operations), auth = one(op.auth);
  eq(op.func.type, "hostFunctionTypeInvokeContract");
  eq(auth.credentials.type, "sorobanCredentialsSourceAccount");
  const args = [addr(borrower), addr(borrower), addr(to), xdr.ScVal.scvVec(actions)];
  const root = invocation(pool, "submit", args, children);
  assert(root.function.value.equals(op.func.value) && auth.rootInvocation.equals(root));
}

function checkOpening(open, borrower, req, row) {
  const { events, tx, value } = open;
  eq(events.length, 4);
  const [deposit, shares] = event(events, pool, "supply_collateral", XLM, borrower);
  const [loan, debt] = event(events, pool, "borrow", USDC, borrower);
  const to = native(tx.operations[0].func.value.args[2]);
  assert(StrKey.isValidEd25519PublicKey(to) && to !== borrower && deposit > 0n && loan > 0n);
  eq(event(events, XLM, "transfer", borrower, pool), deposit);
  eq(event(events, USDC, "transfer", pool, to), loan);
  eq(amount(loan), row.loanUSDC);
  const transfer = invocation(XLM, "transfer", [addr(borrower), addr(pool), nativeToScVal(deposit, { type: "i128" })]);
  poolSubmit(tx, borrower, to, [request(2, XLM, deposit), request(4, USDC, loan)], [transfer]);
  eq(value, { collateral: { 0: shares }, liabilities: { 3: debt }, supply: {} });
  eq([String(debt), String(shares)], [req.debtShares, req.collateralShares]);
  return shares;
}

function checkExit(exit, borrower, collateral) {
  eq(exit.events.length, 2);
  const [returned, redeemed] = event(exit.events, pool, "withdraw_collateral", XLM, borrower);
  eq(redeemed, positive(collateral.sharesLeft));
  eq(event(exit.events, XLM, "transfer", pool, borrower), returned);
  const maximum = one(native(exit.tx.operations[0].func.value.args[3])).amount;
  assert(positive(collateral.remaining) <= returned && returned <= maximum);
  poolSubmit(exit.tx, borrower, borrower, [request(3, XLM, maximum)], []);
  eq(exit.value, { collateral: {}, liabilities: {}, supply: {} });
}

function update(data) {
  eq(data.type, "contractData");
  const { contract, key, val } = data.value;
  return { address: id(contract), key: native(key), value: native(val) };
}

function economics({ events, value, ledger }, auth, shares, updates) {
  const { quote, terms: t } = auth, { borrower, dealer } = t;
  const cap = positive(t.cap), payout = positive(t.payout);
  eq(hex(value), quote);
  eq(events.length, 6);
  const [spent, burned] = event(events, pool, "repay", USDC, borrower);
  const [paid, redeemed] = event(events, pool, "withdraw_collateral", XLM, borrower);
  eq(burned, positive(t.debtShares));
  eq(paid, payout);
  assert(spent > 0n && cap > spent);
  eq(event(events, USDC, "transfer", dealer, pool), cap);
  eq(event(events, USDC, "transfer", pool, dealer), cap - spent);
  eq(event(events, XLM, "transfer", pool, dealer), payout);
  eq(event(events, guard, "QuoteSettled", Buffer.from(quote, "hex")), { borrower, dealer, ledger, pool,
    exact_debt_spent: spent, exact_collateral_payout: payout });
  const rows = updates.filter(r => r.address === pool);
  eq(rows.length, 3);
  const get = (kind, asset) => one(rows.filter(r => r.key.length === 2 && r.key[0] === kind && r.key[1] === asset)).value;
  const bRate = get("ResData", XLM).b_rate;
  const dRate = get("ResData", USDC).d_rate;
  eq(payoff(burned, dRate), spent);
  const collateral = collateralAfter(shares, bRate, payout);
  eq(positive(collateral.sharesBurned), redeemed);
  eq(get("Positions", borrower), { collateral: { 0: positive(collateral.sharesLeft) }, liabilities: {}, supply: {} });
  return { spent, payout, refund: cap - spent, collateral, dRate, bRate };
}

function checkSimulation(a, offer, pair, c, seq, shares) {
  const { terms: t, entryXdr, quote } = a;
  const { params, result } = pair;
  eq([pair.quote, offer.hash, quoteHash(t)], [quote, quote, quote]);
  eq([pair.dealer, offer.dealer, a.dealer], [t.dealer, t.dealer, t.dealer]);
  eq([t.guard, t.pool, t.debtAsset, t.collateralAsset], [guard, pool, USDC, XLM]);
  eq([t.debtShares, t.cap], [c.request.debtShares, c.request.limits.repaymentCap]);
  eq([t.payout, t.expiryLedger], [offer.payout, offer.expiryLedger]);
  assert(t.expiryLedger > c.ledger && t.expiryLedger < LAST);
  assert(a.signedObservationLedger + 5 <= c.ledger && positive(a.observedDebt) < positive(c.debt));
  const entry = verifyDealer(decodeEntry(entryXdr), t);
  eq(digest(entry.toXdr()), pair.digest);
  eq(digest(entryXdr), a.authorizationHash);
  eq(params.authMode, "enforce");
  eq(params.useUpgradedAuth, true);
  const tx = new Transaction(params.transaction, NETWORK);
  eq(tx.toXdr(), params.transaction);
  eq(tx.signatures.length, 0);
  eq(tx.sequence, seq);
  eq(tx.timeBounds.maxTime, String(c.request.limits.expiresAt - 1));
  assert(checkSettlement(tx, t).equals(entry), "Replaced dealer authorization");
  eq(result.latestLedger, c.ledger);
  assert(!("error" in result || "restorePreamble" in result), "No successful simulation");
  const answer = one(result.results);
  eq(answer.auth, tx.operations[0].auth.map(b64));
  const data = decode("SorobanTransactionData", result.transactionData);
  assert(!data.ext.value?.archivedSorobanEntries.length);
  eq(data.resourceFee, positive(result.minResourceFee));
  // These 30 simulations required no additional Blend emission writes.
  // Reserve one increment of 10,000 instructions and round the 10% margin up.
  const fee = data.resourceFee + 3n;
  const gross = 1000n + fee + (fee + 9n) / 10n;
  eq(gross, positive(offer.gross));
  assert(gross <= positive(c.request.limits.maxFee) && positive(t.payout) <= positive(c.request.limits.maxPayout));
  const events = result.events.map(text => {
    const d = decode("DiagnosticEvent", text);
    assert(d.inSuccessfulContractCall && d.event.type.name === "contract");
    return d.event;
  });
  const updates = result.stateChanges.map(change => {
    const key = decode("LedgerKey", change.key);
    const row = decode("LedgerEntry", change.after).data;
    assert(key.type === "contractData" && row.type === "contractData" &&
      key.value.contract.equals(row.value.contract) && key.value.key.equals(row.value.key));
    eq(change.type, id(row.value.contract) === pool ? "updated" : "created");
    return update(row);
  });
  eq(updates.length, 4);
  const status = one(updates.filter(x => x.address === guard));
  eq(hex(status.key), quote);
  eq(status.value, ["Settled"]); // Simulated state only. The cancellation is verified independently.
  const value = native(decode("ScVal", answer.xdr));
  const simulated = economics({ events, value, ledger: c.ledger }, a, shares, updates);
  eq(simulated.spent, positive(c.debt));
  eq(simulated.collateral.remaining, offer.retained);
  eq(offer.outcome, "eligible");
  return { ...simulated, data, nonce: t.dealer + "/" + entry.credentials.value.nonce };
}

export function verifySeries(series, chain, records) {
  const txs = new Set(), quotes = new Set(), nonces = new Set();
  eq(records.length, rounds.length);
  let previous = FIRST - 1;
  for (const [i, record] of records.entries()) {
    const { comparison: c, simulations, transactions: t } = record;
    const row = series.rounds[i];
    eq(row.number, i + 1);
    const open = committed(t.open, row.openingHash, chain);
    const close = committed(t.close, row.settlementHash, chain);
    const cancel = committed(t.cancel, row.cancellationHash, chain);
    const exit = committed(t.exit, row.withdrawalHash, chain);
    const actions = [open, close, cancel, exit];
    for (const a of actions) {
      assert(a.ledger > previous);
      previous = a.ledger;
      txs.add(hex(a.tx.hash()));
    }
    const borrower = open.tx.source;
    eq(BigInt(open.tx.sequence) + 1n, BigInt(close.tx.sequence));
    eq(BigInt(close.tx.sequence) + 1n, BigInt(exit.tx.sequence));
    eq(amount(actions.reduce((sum, a) => sum + a.fee, 0n)), row.roundFeeXLM);
    eq(amount(close.fee), row.settlementFeeXLM);
    eq(close.ledger, row.settlementLedger);
    eq(new Date(time(chain.get(close.ledger)) * 1000).toISOString(), row.settlementUTC);
    eq([simulations.hash, simulations.ledger, c.ledger], [row.settlementHash, row.comparisonLedger, row.comparisonLedger]);
    eq(time(chain.get(c.ledger)), c.asOf);
    assert(open.ledger < c.ledger && c.ledger < close.ledger);
    eq(c.revision, 2);
    eq(c.offers.length, 2);
    eq(c.offersAuthorized.length, 2);
    eq(simulations.pair.length, 2);
    eq(c.offers.map(x => x.dealer).sort(), [...series.dealers].sort());
    const shares = checkOpening(open, borrower, c.request, row);
    const [best, other] = c.offers;
    eq([best.hash, other.hash], [row.quoteHash, row.unusedQuoteHash]);
    eq(best.dealer, series.dealers[Number(row.winner.slice(-1)) - 1]);
    eq(best.gross, close.tx.fee);
    eq(amount(other.payout), row.otherAskXLM);
    eq(other.payout, c.request.limits.maxPayout);
    eq(c.request.limits.maxFee, "5000000");
    eq(close.tx.timeBounds.maxTime, String(c.request.limits.expiresAt - 1));
    const find = (list, hash) => one(list.filter(a => a.quote === hash));
    const auth = offer => find(c.offersAuthorized, offer.hash);
    const simulationsChecked = c.offers.map(offer => {
      const a = auth(offer);
      eq(a.terms.borrower, borrower);
      assert(Number.isSafeInteger(a.signedObservationLedger) && a.signedObservationLedger >= open.ledger);
      const checked = checkSimulation(a, offer, find(simulations.pair, offer.hash), c, close.tx.sequence, shares);
      quotes.add(a.quote);
      nonces.add(checked.nonce);
      return checked;
    });
    const [winner, loser] = simulationsChecked;
    eq([winner.dRate, winner.bRate], [loser.dRate, loser.bRate]);
    const net = o => ({ remaining: o.retained, maxFee: o.gross, tieBreaker: o.hash });
    assert(compareTerms(net(best), net(other)) < 0, "Incorrect ranking");
    const chosen = auth(best), unused = auth(other);
    eq(b64(checkSettlement(close.tx, chosen.terms)), chosen.entryXdr);
    const reserved = close.tx.toEnvelope().value.tx.ext.value.resources;
    const simulated = winner.data.resources;
    eq(reserved.instructions, simulated.instructions + 10000);
    eq([reserved.diskReadBytes, reserved.writeBytes], [simulated.diskReadBytes, simulated.writeBytes]);
    assert(reserved.footprint.equals(simulated.footprint));
    const paid = economics(close, chosen, shares, t.close.poolUpdates.map(text => update(decode("LedgerEntryData", text))));
    assert(paid.spent >= positive(c.debt));
    eq([amount(paid.payout), amount(paid.spent), amount(paid.refund), amount(paid.collateral.remaining)],
      [row.payoutXLM, row.repaidUSDC, row.refundUSDC, row.residualCollateralXLM]);
    checkTerminal(close, t.close, chosen, "Settled", exit.ledger);
    checkCancellation(cancel.tx, unused.terms);
    eq(cancel.events.length, 1);
    eq(event(cancel.events, guard, "QuoteCancelled", Buffer.from(unused.quote, "hex")),
      { borrower, dealer: unused.dealer, ledger: cancel.ledger, pool });
    checkTerminal(cancel, t.cancel, unused, "Cancelled", exit.ledger);
    checkExit(exit, borrower, paid.collateral);
  }
  eq([txs.size, quotes.size, nonces.size], [60, 30, 30]);
  return "Verified 15 RFQs, 30 dealer signatures, 15 same-ledger simulation pairs, 15 settlements, " +
    "15 cancellations and 15 withdrawals. All 30 authorizations expired by ledger " + LAST + ".";
}
