import assert from "node:assert/strict";
import test from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { verifySettlement } from "../scripts/check-settlement.mjs";
import run from "../public/settlement-6524849.json" with { type: "json" };
import { bundledReceipts, competitiveV21, filmedReceiptHash, receipt } from "../lib/receipts.ts";
import { isolateReceiptStore } from "./receipt-fixture.mjs";

globalThis.fetch = () => assert.fail("Unexpected network access in the saved proof test");

test("L6524849 is available offline and independent of the historical registry and filmed receipt", async t => {
  isolateReceiptStore(t);
  const hash = run.transactions.settle.txHash;
  assert.equal(bundledReceipts.length, 18);
  assert.equal(competitiveV21.length, 15);
  assert.equal(new Set([...bundledReceipts.map(row => row.txHash), filmedReceiptHash, hash]).size, 20);
  const saved = await receipt(hash, true);
  const verified = verifySettlement(run);
  assert.equal(verified.txHash, saved.txHash);
  assert.deepEqual(verified.terms, saved.terms);
  assert.equal(saved.ledger, 6524849);
  assert.equal(saved.verificationSource, "saved_archive");
  assert.equal(saved.residualDebt, "0");
  assert.equal(saved.residualShares, "0");
  assert.equal(saved.collateral.remaining, "348807232");
  assert.equal(saved.terms.guard, run.guard);
  assert.deepEqual(await receipt(hash), saved);
  await assert.rejects(receipt(hash, false, async () => ({ status: "FAILED", txHash: hash })));
});

// Exercise the decoded evidence independently of the pinned file digest.
for (const index of [0, 1]) test("verify the signature of Dealer " + (index + 1), () => {
  const copy = structuredClone(run), offer = copy.offers[index];
  const entry = xdr.SorobanAuthorizationEntry.fromXdr(offer.entryXdr, "base64");
  const sig = entry.credentials.value.signature.vec[0].map.find(e => e.key.sym.toString() === "signature");
  const bytes = Buffer.from(offer.entryXdr, "base64"), offset = bytes.indexOf(sig.val.bytes.toBytes());
  assert(offset > 0);
  bytes[offset] ^= 1;
  offer.entryXdr = bytes.toString("base64");
  assert.throws(() => verifySettlement(copy), /Invalid dealer signature/);
});

for (const [label, mutate] of Object.entries({
  "missing extension": p => delete p.transactions.extend,
  "wrong opening fee": p => p.transactions.open.chargedStroops = "1",
  "substituted result set": p => p.transactions.cancel.resultSetXdr = p.transactions.settle.resultSetXdr,
  "broken checkpoint": p => p.headers.pop(),
  "wrong expiry": p => p.offers[0].terms.expiryLedger++,
  "mixed comparison ledgers": p => p.offers[1].simulation.result.latestLedger++,
  "recorded authorization mode": p => p.offers[0].simulation.authMode = "record",
  "swapped ranking": p => p.comparison.ranked.reverse(),
  "false second settlement": p => p.offers[0].terminal.state = "Settled",
  "substituted cancellation": p => p.offers[0].terminal.xdr = p.offers[1].terminal.xdr,
  "false debt": p => p.summary.debtUSDC = "1",
  "wrong refund": p => p.summary.refundUSDC = "0.4999116",
  "confused residual and withdrawal": p => p.summary.withdrawnXLM = p.summary.remainingAtSettlementXLM,
  "different withdrawal": p => p.transactions.withdraw.envelopeXdr = p.transactions.open.envelopeXdr,
})) test("L6524849 rejects " + label, () => {
  const copy = structuredClone(run);
  mutate(copy);
  assert.throws(() => verifySettlement(copy));
});
