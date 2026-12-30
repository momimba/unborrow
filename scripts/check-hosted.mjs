// Read-only production check. Compare the public API with signed XDR for
// bundled records and with the saved projection for the separate filmed close.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bundledReceipts, exampleReceipt, onboardingReceipt, verifySaved } from "../lib/receipts.ts";

const app = "https://unborrow.vercel.app";
const filmed = JSON.parse(readFileSync("docs/evidence/receipt-6457170.json", "utf8"));
const bundled = bundledReceipts.map(saved => verifySaved(saved.txHash, saved));
const path = hash => "/receipt/" + hash + "?source=saved_archive";

async function get(url) {
  const response = await fetch(app + url, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 200, url);
  return response;
}

const proofs = await (await get("/proofs")).text();
const links = [...proofs.matchAll(/href="(?:https:\/\/unborrow\.vercel\.app)?(\/receipt\/[^"]+)"/g)];
const records = [...bundled, filmed, verifySaved(onboardingReceipt.txHash, onboardingReceipt)];
assert(proofs.includes('href="/settlement-6524849.json"'));
assert.deepEqual(Buffer.from(await (await get("/settlement-6524849.json")).arrayBuffer()),
  readFileSync("public/settlement-6524849.json"));
// On Ice is also linked from its own evidence card.
assert.deepEqual(new Set(links.map(m => m[1])), new Set(records.map(r => path(r.txHash))));
assert.equal(new Set(records.map(r => r.txHash)).size, 20);
assert.match(proofs, /Blend V2 Legacy/);
assert((await (await get("/proofs/example")).text()).includes(exampleReceipt.txHash));

for (const expected of records) {
  const { txHash, ledger } = expected;
  const html = await (await get(path(txHash))).text();
  assert(html.includes(txHash) && html.includes('data-verification-source="saved_archive"'), path(txHash));
  const result = await (await get("/api/receipts/" + txHash + "?source=saved_archive")).json();
  assert.deepEqual(result, expected);
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
  console.log(ledger, txHash, expected === filmed ? "filmed projection" : "signed archive");
}
console.log("Verified", bundled.length, "bundled receipts, the filmed receipt and the separate L6524849 run.");
