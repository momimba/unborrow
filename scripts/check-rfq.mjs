import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { digest, headersOf, publishedSeries, rounds, verifySeries } from "./rfq-proof.mjs";

const base = "docs/evidence/rfq-2026-12-28/";
const names = ["comparison.json", "enforced-simulations.json", "transactions.json"];
const list = dir => readdirSync(base + dir, { withFileTypes: true }).map(entry => {
  assert(!entry.isSymbolicLink(), "Unexpected link in RFQ evidence");
  return entry.name;
}).sort();
assert.deepEqual(list(""), [...rounds, "README.md", "headers.json", "manifest.json"].sort());
const bytes = readFileSync(base + "manifest.json");
assert.equal(digest(bytes), "1b9a88fa56e21b79f449db2b63be57b1819394538bc506dcd818d4d65243bdd4");
const manifest = JSON.parse(bytes);
const paths = ["headers.json", ...rounds.flatMap(n => names.map(name => n + "/" + name))];
assert.deepEqual(Object.keys(manifest.files), paths);
function read(file) {
  const data = readFileSync(base + file);
  assert.equal(digest(data), manifest.files[file], file);
  return JSON.parse(data);
}
const records = rounds.map(n => {
  assert.deepEqual(list(n), names);
  const [comparison, simulations, transactions] = names.map(name => read(n + "/" + name));
  return { comparison, simulations, transactions };
});
console.log(verifySeries(publishedSeries(), headersOf(read("headers.json")), records));
