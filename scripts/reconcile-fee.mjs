// Read-only historical check. Compare the archived RPC response to both public
// services and examine every account change between the two closed ledgers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { StrKey, xdr } from "@stellar/stellar-sdk";
import { server } from "../lib/chain.ts";
import { decodeReceipt } from "../lib/proof.ts";
import { RPC_URL } from "../lib/terms.ts";

const { quote, transactions } = JSON.parse(readFileSync("evidence/stage3-freighter-settlement.json", "utf8"));
const saved = transactions.at(-1);
const { txHash } = saved;
const before = quote.before;
const after = quote.proof.after;
const borrower = quote.terms.borrower;
const horizon = "https://horizon-testnet.stellar.org/transactions/" + txHash;
const [response, record, { ledgers }] = await Promise.all([
  fetch(horizon, { signal: AbortSignal.timeout(30000) }), server.getTransaction(txHash),
  server.getLedgers({ startLedger: before.ledger + 1, pagination: { limit: after.ledger - before.ledger } }),
]);
assert(response.ok);
const h = await response.json();
assert(h.successful && h.hash === txHash && h.ledger === saved.ledger);
assert(record.status === "SUCCESS" && record.txHash === txHash && record.ledger === saved.ledger);
assert(h.envelope_xdr === saved.envelopeXdr && record.envelopeXdr.toXdr("base64") === saved.envelopeXdr);
assert(h.result_xdr === saved.resultXdr && record.resultXdr.toXdr("base64") === saved.resultXdr);
const receipt = decodeReceipt(record);
const { networkFee: fee } = receipt;
const original = xdr.TransactionMeta.fromXdr(saved.resultMetaXdr, "base64");
assert.deepEqual(decodeReceipt({ ...record, resultMetaXdr: original }), receipt);
assert.equal(h.fee_account, fee.payer);
assert.equal(h.fee_charged, fee.stroops);
assert.equal(!!h.fee_bump_transaction, fee.feeBump);
assert.equal(fee.payer, borrower);
assert.equal(record.feeBump, false);
assert.equal(ledgers.length, after.ledger - before.ledger);
const changes = [];
const scanned = ledgers.map(({ sequence, hash, metadataXdr }, i) => {
  assert.equal(sequence, before.ledger + 1 + i);
  const close = metadataXdr.value;
  assert.equal(close.ledgerHeader.hash.toString(), hash);
  if (i) assert.equal(close.ledgerHeader.header.previousLedgerHash.toString(), ledgers[i - 1].hash);
  assert.equal(close.upgradesProcessing.length, 0);
  for (const tx of close.txProcessing) {
    const id = tx.result.transactionHash.toString();
    const meta = tx.txApplyProcessing.value;
    if (id === txHash) {
      assert.equal(tx.result.result.toXdr("base64"), saved.resultXdr);
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32BE(tx.feeProcessing.length);
      assert.equal(Buffer.concat([prefix, ...tx.feeProcessing.map(c => c.toXdr())]).toString("base64"), h.fee_meta_xdr);
    }
    const phases = [
      ["feeProcessing", tx.feeProcessing], ["txChangesBefore", meta.txChangesBefore],
      ...meta.operations.map(op => ["operation", op.changes]), ["txChangesAfter", meta.txChangesAfter],
      ["postTxApplyFeeProcessing", tx.postTxApplyFeeProcessing],
    ];
    for (const [phase, entries] of phases) {
      const balances = [];
      for (const c of entries) {
        const d = c.value.data ?? c.value;
        if (d.type !== "account" || StrKey.encodeEd25519PublicKey(d.value.accountId.value.toBytes()) !== borrower) continue;
        assert(["ledgerEntryState", "ledgerEntryUpdated"].includes(c.type), "Unexpected account creation or removal.");
        balances.push(String(d.value.balance));
      }
      if (!balances.length) continue;
      assert.equal(balances.length, 2);
      changes.push({ ledger: sequence, txHash: id, phase, from: balances[0], to: balances[1] });
    }
  }
  return { sequence, hash, transactions: close.txProcessing.length };
});
const delta = BigInt(before.borrower.xlm) - BigInt(after.borrower.xlm);
const movements = changes.filter(c => c.from !== c.to);
assert.deepEqual(movements.map(c => [c.txHash, c.phase]), [
  [txHash, "feeProcessing"], [txHash, "postTxApplyFeeProcessing"],
]);
const [debit, credit] = movements;
assert.equal(debit.from, before.borrower.xlm);
assert.equal(debit.to, credit.from);
assert.equal(credit.to, after.borrower.xlm);
assert.equal(BigInt(debit.from) - BigInt(debit.to), BigInt(fee.debitStroops));
assert.equal(BigInt(credit.to) - BigInt(credit.from), BigInt(fee.refundStroops));
const remainder = delta - BigInt(fee.stroops);
assert.equal(remainder, 0n);
console.log(JSON.stringify({
  horizon, rpc: RPC_URL, txHash, ledger: record.ledger, source: h.source_account,
  maxFeeStroops: h.max_fee, networkFee: fee, borrower, fromLedgerExclusive: before.ledger,
  throughLedger: after.ledger, scanned, changes, observedDebitStroops: String(delta),
  otherBorrowerMovements: [], unexplainedStroops: String(remainder),
  poolToDealerStroops: receipt.payout,
}, null, 2));
