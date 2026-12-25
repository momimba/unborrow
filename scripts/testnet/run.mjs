// The only process which owns the disposable Testnet signers is the browser.
// Node loads the Wasm and stores public, already-confirmed RPC evidence.
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Networks } from "@stellar/stellar-sdk";

const [mode, guard, label] = process.argv.slice(2);
assert(["deploy", "verify"].includes(mode));
if (mode === "verify") assert.match(guard, /^C[A-Z2-7]{55}$/);
const wasm = await readFile(process.env.GUARD_WASM || "evidence/close_quote_guard.wasm");
const wasmHash = createHash("sha256").update(wasm).digest("hex");
const file = label || `testnet-${mode}-${Date.now()}`;
assert.match(file, /^[a-z0-9-]+$/);
const target = `evidence/${file}.json`;
const bundle = await build({
  entryPoints: [`scripts/testnet/${mode}.ts`], bundle: true, write: false,
  platform: "browser", target: "es2022", globalName: "runTestnet",
});
const browser = await chromium.launch({
  executablePath: process.env.CLOSE_QUOTE_CHROMIUM,
  args: ["--disable-breakpad", "--disable-crash-reporter"],
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  // A blank, same-origin page has access to the local public account helpers
  // without loading any page scripts, extensions or hot-reload clients.
  const url = "http://127.0.0.1:3000/testnet-check";
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(url);
  const proof = { network: Networks.TESTNET, wasmHash, transactions: [] };
  await page.exposeFunction("confirmedRecord", async record => {
    assert.match(record.txHash, /^[a-f0-9]{64}$/);
    assert(["SUCCESS", "FAILED"].includes(record.status));
    proof.transactions.push(record);
    console.log(record.label, record.status, record.ledger, record.txHash);
    await writeFile(target, JSON.stringify(proof, null, 2) + "\n",
      { flag: proof.transactions.length === 1 ? "wx" : "w" });
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(input => window.runTestnet.run(input),
    { guard, wasm: wasm.toString("base64"), wasmHash });
  assert(proof.transactions.length > 0);
  await writeFile(target, JSON.stringify({ ...proof, ...result }, null, 2) + "\n");
  console.log("Verified", result.guard, target);
} finally {
  await browser.close();
}
