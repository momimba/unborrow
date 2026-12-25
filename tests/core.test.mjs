import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { archivedRecord } from "../lib/archive.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { headline } from "../lib/format.ts";
import { endpoint } from "../lib/http.ts";
import { decodeReceipt } from "../lib/proof.ts";
import { RATE, amount } from "../lib/terms.ts";

const archive = name => JSON.parse(readFileSync(new URL("../evidence/stage3-freighter-" + name + ".json", import.meta.url)));

test("original settlement XDR supplies collateral, fee and repayment independently of the quote", () => {
  const { transactions } = archive("settlement");
  const receipt = decodeReceipt(archivedRecord(transactions[1]));
  assert.deepEqual(receipt.collateral, {
    bRate: "3424587777097", sharesBefore: "5840137816", sharesBurned: "730375371",
    sharesLeft: "5109762445", remaining: "17498830013",
  });
  assert.equal(amount(receipt.debtSpent), "100.0000279");
  assert.equal(amount(receipt.fee), "0.2419736");
  assert.equal(amount(receipt.payout), "250.1234567");
  assert.equal(BigInt(receipt.debtSpent) + BigInt(receipt.refund), BigInt(receipt.terms.cap));
  assert.equal(receipt.residualShares, "0");
  assert.throws(() => decodeReceipt(archivedRecord(archive("cancellation").transactions[1])));
});

test("the receipt rejects a one-unit change to the committed withdrawal event", () => {
  const record = archivedRecord(archive("settlement").transactions[1]);
  const { events } = record.resultMetaXdr.value.operations[0];
  const event = events.find(e => scValToNative(e.body.value.topics[0]) === "withdraw_collateral");
  const fields = event.body.value.data.value;
  fields[1] = nativeToScVal(scValToNative(fields[1]) + 1n, { type: "i128" });
  assert.throws(() => decodeReceipt(record), /events do not match the transaction result commitment/);
});

test("the receipt cross-checks the remaining shares against the XLM reserve and withdrawal", () => {
  const record = archivedRecord(archive("settlement").transactions[1]);
  const { changes } = record.resultMetaXdr.value.operations[0];
  const position = changes.find(c => c.type === "ledgerEntryUpdated" && c.value.data.type === "contractData" &&
    scValToNative(c.value.data.value.key)?.[0] === "Positions").value.data.value.val;
  const collateral = position.value.find(field => scValToNative(field.key) === "collateral").val.value[0];
  collateral.val = nativeToScVal(scValToNative(collateral.val) + 1n, { type: "i128" });
  assert.throws(() => decodeReceipt(record), /withdrawn shares or remaining collateral mismatch/);
});

test("withdrawal rounds shares up and residual value down, even past Number.MAX_SAFE_INTEGER", () => {
  assert.equal(collateralAfter(8n, 3n * RATE / 2n, 2n).sharesLeft, "6");
  assert.equal(collateralAfter(9n, 3n * RATE / 2n, 2n).remaining, "10");
  assert.equal(collateralAfter(1n, RATE, 1n).remaining, "0");
  assert.throws(() => collateralAfter(1n, RATE, 2n));
  assert.throws(() => collateralAfter(1n, 0n, 1n));
  const large = 900719925474099300001n;
  assert.equal(collateralAfter(large, RATE, 1n).remaining, "900719925474099300000");
  assert.deepEqual(headline(large), { text: "90,071,992,547,409.93", approximate: true });
  assert.deepEqual(headline(9999999n), { text: "1.00", approximate: true });
  assert.deepEqual(headline("1005000000"), { text: "100.50", approximate: false });
  assert.equal(amount(1n), "0.0000001");
});

test("only same-origin JSON posts to a trusted Testnet host can reach the coordinator", async t => {
  const host = "rfq-test.vercel.app";
  const origin = "https://" + host;
  const previous = { ...process.env };
  t.after(() => {
    for (const k of ["VERCEL", "VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"]) {
      if (previous[k] !== undefined) process.env[k] = previous[k];
      else delete process.env[k];
    }
  });
  process.env.VERCEL = "1";
  process.env.VERCEL_PROJECT_PRODUCTION_URL = host;
  let calls = 0;
  async function send(headers, body = "{}") {
    const req = new Request(origin + "/api/quotes", {
      method: "POST", headers: { "content-type": "application/json", host, origin, ...headers }, body,
    });
    const res = await endpoint(req, async x => { calls++; return x; });
    assert.match(res.headers.get("cache-control"), /no-store/);
    return res.status;
  }
  assert.equal(await send({}), 200);
  assert.equal(await send({ origin: "https://other.invalid" }), 400);
  assert.equal(await send({ origin: "http://" + host }), 400);
  assert.equal(await send({ origin: "https://example.com", host: "example.com", "x-forwarded-host": host }), 400);
  assert.equal(await send({ "content-type": "text/plain" }), 400);
  assert.equal(await send({}, "[]"), 400);
  assert.equal(await send({ "content-length": "2" }, JSON.stringify({ test: "a".repeat(12_288) })), 400);
  assert.equal(calls, 1);
});
