// Replays the receipt decoder and authentication checks on public, confirmed
// XDR. The observations are distinct from facts committed by the blockchain.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Address, scValToNative, Transaction, xdr } from "@stellar/stellar-sdk";
import { checkCloseTx, decodeEntry, verifySigned } from "../lib/auth.ts";
import { unchanged } from "../lib/chain.ts";
import { quoteHash } from "../lib/codec.ts";
import { decodeCancellation, decodeReceipt, txId, verifyEnvelope } from "../lib/proof.ts";
import { amount, LIFETIME, NETWORK, payoff, POOL, verifyAccrual } from "../lib/terms.ts";

const load = name => JSON.parse(readFileSync("evidence/" + name + ".json", "utf8"));
const observations = load("observations");
const stage1 = load("stage1-freighter").quote;
const sample = observations.stage1.afterCloses;
assert.equal(observations.stage1.id, stage1.id);
assert.equal(sample.ledger, stage1.signedAt.ledger + 5);
assert.equal(sample.debtShares, stage1.terms.debtShares);
assert.equal(payoff(BigInt(sample.debtShares), BigInt(sample.dRate)), BigInt(sample.debt));
assert(BigInt(sample.debt) > BigInt(stage1.signedAt.debt));
assert(BigInt(sample.debt) <= BigInt(stage1.before.debt));
assert.equal(sample.borrowerUsdc, "0");

function parse(r) {
  assert.equal(r.status, "SUCCESS");
  return {
    txHash: r.txHash, ledger: r.ledger,
    envelopeXdr: xdr.TransactionEnvelope.fromXdr(r.envelopeXdr, "base64"),
    resultXdr: xdr.TransactionResult.fromXdr(r.resultXdr, "base64"),
    resultMetaXdr: xdr.TransactionMeta.fromXdr(r.resultMetaXdr, "base64"),
  };
}

function checkFee(q, record, r) {
  const audit = load("stage3-network-fee");
  assert.equal(record.txHash, audit.txHash);
  assert.equal(audit.ledger, record.ledger);
  assert.equal(audit.source, q.terms.borrower);
  assert.equal(audit.borrower, q.terms.borrower);
  assert.equal(audit.maxFeeStroops, new Transaction(record.envelopeXdr, NETWORK).fee);
  assert.deepEqual(r.networkFee, audit.networkFee);
  assert.equal(r.networkFee.label, "Network fee");
  assert.equal(r.networkFee.payer, audit.borrower);
  assert.equal(r.networkFee.feeBump, false);
  assert.equal(r.networkFee.stroops, String(record.resultXdr.feeCharged));
  assert.equal(audit.fromLedgerExclusive, q.before.ledger);
  assert.equal(audit.throughLedger, q.proof.after.ledger);
  assert.deepEqual(audit.scanned.map(l => l.sequence), [6349172, 6349173]);
  const [debit, unchangedBalance, refund] = audit.changes;
  assert.equal(debit.from, q.before.borrower.xlm);
  assert.equal(debit.to, unchangedBalance.from);
  assert.equal(unchangedBalance.from, unchangedBalance.to);
  assert.equal(unchangedBalance.to, refund.from);
  assert.equal(refund.to, q.proof.after.borrower.xlm);
  assert.equal(BigInt(debit.from) - BigInt(debit.to), BigInt(r.networkFee.debitStroops));
  assert.equal(BigInt(refund.to) - BigInt(refund.from), BigInt(r.networkFee.refundStroops));
  const observed = BigInt(debit.from) - BigInt(refund.to);
  assert.equal(String(observed), audit.observedDebitStroops);
  assert.equal(observed - record.resultXdr.feeCharged, 0n);
  assert.equal(audit.unexplainedStroops, "0");
  assert.deepEqual(audit.otherBorrowerMovements, []);
  assert.equal(audit.poolToDealerStroops, r.payout);

  // Removing the explicit Soroban breakdown must never manufacture rent.
  const clone = () => xdr.TransactionMeta.fromXdr(record.resultMetaXdr.toXdr());
  const noRent = clone();
  noRent.value.sorobanMeta.ext = xdr.SorobanTransactionMetaExt.v0();
  const minimal = decodeReceipt({ ...record, resultMetaXdr: noRent });
  assert.equal(minimal.networkFee.stroops, r.fee);
  assert.equal(minimal.networkFee.rentStroops, undefined);
  const missingRefund = clone();
  missingRefund.value.events.pop();
  assert.throws(() => decodeReceipt({ ...record, resultMetaXdr: missingRefund }), /Network fee events/);
  assert.throws(() => decodeReceipt({ ...record, feeBump: true }), /Unverified transaction/);
  console.log("Network fee confirmed in stroops", r.networkFee.stroops, "unexplained", audit.unexplainedStroops);
}

function checkQuote(source, outcome) {
  const { network, transactions, quote: q } = load("stage3-" + source + "-" + outcome);
  assert.equal(network, NETWORK);
  const t = q.terms;
  assert.equal(t.expiryLedger, q.createdLedger + LIFETIME);
  assert(q.signedAt.ledger >= q.createdLedger);
  const original = verifySigned(q);
  const [loan, record] = transactions.map(parse);
  assert.equal(transactions.length, 2);
  const opened = new Transaction(loan.envelopeXdr, NETWORK);
  verifyEnvelope(opened, t.borrower);
  assert.equal(txId(opened), loan.txHash);
  assert.equal(loan.resultXdr.result.type, "txSuccess");
  const call = opened.operations[0].func.invokeContract;
  assert.equal(Address.fromScAddress(call.contractAddress).toString(), POOL);
  assert.equal(call.functionName.toString(), "submit");
  assert.equal(scValToNative(call.args[0]), t.borrower);
  assert.equal(scValToNative(call.args[2]), t.dealer);
  assert.equal(scValToNative(loan.resultMetaXdr.value.sorobanMeta.returnValue).liabilities[3], BigInt(t.debtShares));
  assert(loan.ledger <= q.signedAt.ledger);
  assert.equal(q.signedAt.borrower.usdc, "0");
  if (outcome === "settlement") {
    assert.equal(q.state, "SETTLED");
    verifyAccrual({ ...q, state: "DEALER_SIGNED" }, q.before);
    const fresh = decodeEntry(q.freshDealer);
    assert.equal(fresh.rootInvocation.toXdr("base64"), original.rootInvocation.toXdr("base64"));
    assert.equal(fresh.credentials.value.signature.type, "scvVoid");
    const tx = new Transaction(record.envelopeXdr, network);
    checkCloseTx(tx, q);
    const r = decodeReceipt(record);
    assert.deepEqual(r.terms, t);
    assert.equal(r.quoteHash, quoteHash(t));
    for (const k of ["txHash", "ledger", "quoteHash", "debtSpent", "refund", "payout", "fee"])
      assert.equal(r[k], q.proof[k]);
    assert.equal(r.residualShares, "0");
    assert.equal(r.residualDebt, "0");
    assert.equal(r.payout, t.payout);
    assert(BigInt(r.debtSpent) >= BigInt(q.before.debt));
    assert(q.before.ledger <= q.simulationLedger && q.simulationLedger < r.ledger);
    const after = q.proof.after;
    assert.equal(after.debt, "0");
    assert.equal(after.debtShares, "0");
    assert.equal(after.borrower.usdc, "0");
    assert.equal(BigInt(after.dealer.xlm) - BigInt(q.before.dealer.xlm), BigInt(t.payout));
    assert.equal(BigInt(q.before.dealer.usdc) - BigInt(after.dealer.usdc), BigInt(r.debtSpent));
    assert.equal(BigInt(q.before.borrower.xlm) - BigInt(after.borrower.xlm), BigInt(r.fee));
    assert.throws(() => decodeReceipt({ ...record, txHash: "0".repeat(64) }));
    assert.throws(() => decodeReceipt({ ...record, resultXdr: loan.resultXdr }));
    if (source === "freighter") {
      checkFee(q, record, r);
      const { accrual, signedOutReceipt: page } = observations.stage3;
      assert.equal(accrual.id, q.id);
      assert.deepEqual(accrual.atSignatureReceipt, q.signedAt);
      verifyAccrual({ ...q, state: "DEALER_SIGNED" }, accrual.afterCloses);
      assert(accrual.afterCloses.ledger <= q.before.ledger);
      assert.equal(page.id, q.id);
      assert.equal(page.extension, false);
      assert.equal(page.localStorageKeys, 0);
      assert.equal(page.url, "http://127.0.0.1:3000/receipt/" + record.txHash);
      for (const fact of [t.borrower, t.dealer, t.pool, t.guard, r.quoteHash, r.txHash, String(r.ledger),
        amount(r.debtSpent), amount(r.refund), amount(r.payout), amount(r.fee), "0.0000000 USDC (0 raw shares)"])
        assert(page.content.includes(fact));
    }
  } else {
    assert.equal(q.state, "CANCELLED");
    assert.throws(() => decodeReceipt(record));
    const r = decodeCancellation(record);
    assert.deepEqual(r.terms, t);
    assert.equal(r.quoteHash, quoteHash(t));
    for (const k of ["txHash", "ledger", "fee"]) assert.equal(r[k], q.cancellation[k]);
    unchanged(q.cancellation.before, q.cancellation.after, BigInt(r.fee));
    assert(q.rejection.ledger >= r.ledger);
    assert(q.rejection.error.includes("Error(Contract, #8)"));
    assert.equal(q.rejection.txHash, undefined);
    assert.equal(q.pendingHash, undefined);
    assert.equal(transactions.at(-1).txHash, q.cancellation.txHash);
    unchanged(q.rejection.before, q.rejection.after);
    assert.equal(q.rejection.before.debtShares, t.debtShares);
    assert.equal(q.proof, undefined);
    if (source === "freighter") assert.equal(observations.stage3.rejection.id, q.id);
  }
  console.log(source === "freighter" ? "Freighter / Varial" : "Playwright", q.state, record.ledger, record.txHash);
  if (q.rejection) console.log("Subsequent execution blocked in RPC simulation only", q.rejection.ledger, q.rejection.error);
}
for (const source of ["freighter", "playwright"]) {
  checkQuote(source, "settlement");
  checkQuote(source, "cancellation");
}
