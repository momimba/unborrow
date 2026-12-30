import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { headersOf, publishedSeries, rounds, verifySeries } from "../scripts/rfq-proof.mjs";

const read = file => JSON.parse(readFileSync("docs/evidence/rfq-2026-12-28/" + file + ".json"));
const headers = read("headers"), chain = headersOf(headers), series = publishedSeries();
const records = rounds.map(n => ({
  comparison: read(n + "/comparison"), simulations: read(n + "/enforced-simulations"),
  transactions: read(n + "/transactions"),
}));

// Bypass file digests deliberately. Fail on the evidence itself, even if a
// modified file has been rehashed by the person handing out the package.
test("all historical quotes and terminal results agree without RPC", () => {
  assert.match(verifySeries(series, chain, records), /15 cancellations/);
});

test("reject a truncated, reordered or substituted Testnet ledger chain", () => {
  assert.throws(() => headersOf(headers.slice(1)));
  assert.throws(() => headersOf(headers.with(10, headers[11])));
  assert.throws(() => headersOf(headers.with(-1, headers.at(-2))));
});

test("verify both dealer signatures, including the cancelled entry", () => {
  for (const offer of records[0].comparison.offers) {
    const changed = structuredClone(records[0]);
    const a = changed.comparison.offersAuthorized.find(a => a.quote === offer.hash);
    const entry = xdr.SorobanAuthorizationEntry.fromXdr(a.entryXdr, "base64");
    const sig = entry.credentials.value.signature.vec[0].map.find(e => e.key.sym.toString() === "signature");
    const bytes = Buffer.from(a.entryXdr, "base64");
    const at = bytes.indexOf(sig.val.bytes.toBytes());
    assert(at > 0);
    bytes[at] ^= 1;
    a.entryXdr = bytes.toString("base64");
    assert.throws(() => verifySeries(series, chain, records.with(0, changed)), /Invalid dealer signature/);
  }
});

for (const [label, change] of Object.entries({
  "a replaced quote nonce": c => c.offersAuthorized[1].terms.nonce = "0",
  "a mismatched pool": c => c.offersAuthorized[0].terms.pool = c.offersAuthorized[0].terms.guard,
  "a different repayment cap": c => c.request.limits.repaymentCap = "1",
  "a forged fee": c => c.offers[1].gross = "1",
  "a forged retained balance": c => c.offers[0].retained = "1",
  "a reversed ranking": c => c.offers.reverse(),
  "a reused dealer": c => c.offers[1].dealer = c.offers[0].dealer,
  "a different comparison ledger": c => c.ledger++,
  "a stale expiry": c => c.offersAuthorized[1].terms.expiryLedger = c.ledger,
  "a different authorization digest": c => c.offersAuthorized[1].authorizationHash = "0".repeat(64),
  "a crossed simulation": (_, s) => s.pair[1].result.latestLedger++,
  "a recorded simulation": (_, s) => s.pair[0].params.authMode = "record",
  "a failed simulation": (_, s) => s.pair[0].result.error = "rejected",
  "an extra simulation result": (_, s) => s.pair.push(s.pair[0]),
  "a swapped simulation receipt": (_, s) => s.pair[0].result.results = s.pair[1].result.results,
  "a missing repayment event": (_, s) => s.pair[1].result.events.shift(),
  "a swapped cancellation": (_, __, t) => t.cancel = records[1].transactions.cancel,
  "a settled loser": (_, __, t) => t.cancel.terminal.xdr = t.close.terminal.xdr,
  "a changed terminal ledger": (_, __, t) => t.close.terminal.lastModifiedLedgerSeq++,
  "a forged commitment": (_, __, t) => t.close.successPreimageXdr = t.cancel.successPreimageXdr,
  "a different result set": (_, __, t) => t.close.resultSetXdr = t.open.resultSetXdr,
  "a different withdrawal": (_, __, t) => t.exit.envelopeXdr = t.open.envelopeXdr,
})) test("the offline verifier rejects " + label, () => {
  const r = structuredClone(records[0]);
  change(r.comparison, r.simulations, r.transactions);
  assert.throws(() => verifySeries(series, chain, records.with(0, r)));
});
