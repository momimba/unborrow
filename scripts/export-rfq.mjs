// Manual archival tool. Read the original, pinned collection in place. Never
// export wallet snapshots, RFQ messages, session identifiers or failed attempts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Address, Keypair, Transaction, scValToNative, xdr } from "@stellar/stellar-sdk";
import { checkSettlement } from "../lib/auth.ts";
import { v21 } from "../lib/exit/market.ts";
import { NETWORK } from "../lib/terms.ts";
import { digest, headersOf, verifySeries, publishedSeries, rounds } from "./rfq-proof.mjs";

const [source, headersFile, output] = process.argv.slice(2);
assert(source && headersFile && output, "Expected the original evidence directory, headers.json and a new output directory.");
const sums = readFileSync(join(source, "SHA256SUMS"));
assert.equal(digest(sums), "d0a675967bc1622d3d218593de94aebaed3970240d2bc07e5608e99459036470");
const expected = new Map(sums.toString().trimEnd().split("\n").map(line => [line.slice(66), line.slice(0, 64)]));
const series = publishedSeries();
const headers = JSON.parse(readFileSync(headersFile));
const chain = headersOf(headers);
const encode = value => JSON.stringify(value, null, 2) + "\n";
const files = new Map([["headers.json", encode(headers)]]);
const pick = (obj, ...keys) => Object.fromEntries(keys.map(k => [k, obj[k]]));
const from = (type, text) => xdr[type].fromXdr(text, "base64");
const id = address => Address.fromScAddress(address).toString();

function projection(result) {
  assert(!result.error && !result.restorePreamble && result.results.length === 1);
  const events = result.events.filter(text => {
    const d = from("DiagnosticEvent", text);
    if (d.event.type.name !== "contract") return false;
    assert(d.inSuccessfulContractCall);
    return true;
  });
  const stateChanges = [];
  for (const change of result.stateChanges) {
    if (!change.after) continue;
    const key = from("LedgerKey", change.key);
    if (key.type !== "contractData") continue;
    const address = id(key.value.contract);
    const k = key.value.key;
    if ((address === v21.pool && k.type === "scvVec" && ["Positions", "ResData"].includes(scValToNative(k)[0])) ||
        (address === v21.guard && k.type === "scvBytes")) {
      stateChanges.push(pick(change, "type", "key", "after"));
    }
  }
  return { ...pick(result, "latestLedger", "transactionData", "minResourceFee"),
    results: [pick(result.results[0], "auth", "xdr")], events, stateChanges };
}

function extract(number, row) {
  const sources = {};
  function original(name) {
    const path = "closes/" + number + "/" + name + ".json";
    const bytes = readFileSync(join(source, path));
    assert.equal(digest(bytes), expected.get(path), path);
    sources[name] = digest(bytes);
    return JSON.parse(bytes);
  }
  const c = original("comparison"), s = original("enforced-simulations");
  const approvals = original("approvals"), req = approvals.request;
  assert.equal(approvals.round, row.number);
  assert.equal(approvals.network, NETWORK);
  assert.equal(approvals.guard, v21.guard);
  assert.equal(approvals.pool, v21.pool);
  assert(Keypair.fromPublicKey(req.borrower).verify(Buffer.from(req.sep53Digest, "hex"), Buffer.from(req.signatureBase64, "base64")));
  const archive = original("archive");
  const bundled = readFileSync("records/receipts/blend-v21-rfq-" + row.settlementLedger + ".json");
  assert.equal(digest(bundled), sources.archive, "Archived close differs from the published receipt.");
  const receipt = original("receipt");
  assert.equal(receipt.txHash, row.settlementHash);
  assert.equal(receipt.residualDebt, "0");
  assert.equal(receipt.residualShares, "0");
  const transactions = {};
  const terminal = original("exit.states").after;
  assert.equal(chain.get(terminal.header.sequence).toXdr("base64"), terminal.header.headerXdr);
  for (const action of ["open", "close", "cancel", "exit"]) {
    const raw = original(action), proof = original(action + ".ledger");
    assert.equal(raw.feeBump, false);
    assert.equal(proof.transaction, raw.txHash);
    assert.equal(proof.network, NETWORK);
    assert.equal(proof.ledger, raw.ledger);
    assert(from("LedgerHeaderHistoryEntry", proof.headerXdr).header.equals(chain.get(raw.ledger)));
    if (action === "close") {
      for (const key of ["ledger", "txHash", "envelopeXdr", "resultXdr", "status"]) assert.equal(archive[key], raw[key]);
    }
    const meta = from("TransactionMeta", raw.resultMetaXdr);
    assert.equal(meta.type, "v4");
    assert.equal(meta.value.operations.length, 1);
    const events = meta.value.operations[0].events;
    const returnValue = meta.value.sorobanMeta.returnValue;
    const success = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue });
    transactions[action] = { ...pick(raw, "ledger", "status", "txHash", "envelopeXdr", "resultXdr"),
      resultSetXdr: proof.resultSetXdr, successPreimageXdr: success.toXdr("base64") };
    if (action === "close") {
      transactions.close.poolUpdates = meta.value.operations[0].changes.flatMap(change => {
        if (change.type !== "ledgerEntryUpdated" || change.value.data.type !== "contractData") return [];
        const data = change.value.data.value;
        if (id(data.contract) !== v21.pool || data.key.type !== "scvVec" ||
            !["Positions", "ResData"].includes(scValToNative(data.key)[0])) return [];
        return [change.value.data.toXdr("base64")];
      });
    }
    if (action === "close" || action === "cancel") {
      const match = terminal.state.entries.filter(e => {
        const key = from("LedgerKey", e.key);
        return key.type === "contractData" && id(key.value.contract) === v21.guard && key.value.key.equals(returnValue);
      });
      assert.equal(match.length, 1);
      transactions[action].terminal = { ledger: terminal.state.latestLedger,
        ...pick(match[0], "key", "xdr", "lastModifiedLedgerSeq", "liveUntilLedgerSeq") };
    }
  }
  const offersAuthorized = c.offersAuthorized.map(a => {
    const pair = s.pair.find(p => p.quote === a.quote);
    const tx = new Transaction(pair.params.transaction, NETWORK);
    const call = tx.operations[0].func.value;
    const q = scValToNative(call.args[0]);
    const terms = { guard: id(call.contractAddress), pool: q.pool, borrower: q.borrower, dealer: q.dealer,
      debtAsset: q.debt_asset, collateralAsset: q.collateral_asset, debtShares: String(q.expected_debt_shares),
      cap: String(q.max_repay_amount), payout: String(q.agreed_collateral_payout),
      expiryLedger: q.expiry_ledger, nonce: String(q.nonce) };
    const entry = checkSettlement(tx, terms);
    assert.equal(terms.borrower, req.borrower);
    return { ...pick(a, "dealer", "quote", "signedObservationLedger", "observedDebt", "authorizationHash"),
      terms, entryXdr: entry.toXdr("base64") };
  });
  const comparison = { ...pick(c, "ledger", "asOf", "revision", "debt"),
    request: { ...pick(req, "debtShares", "collateralShares"),
      limits: pick(req.terms, "maxPayout", "repaymentCap", "maxFee", "expiresAt") },
    offers: c.offers.map(o => pick(o, "dealer", "hash", "payout", "expiryLedger", "outcome", "gross", "retained")),
    offersAuthorized };
  const simulations = { ...pick(s, "ledger", "hash"), pair: s.pair.map(p => ({
    ...pick(p, "quote", "dealer", "digest"), params: pick(p.params, "transaction", "authMode", "useUpgradedAuth"),
    result: projection(p.result),
  })) };
  for (const [file, value] of Object.entries({ comparison, "enforced-simulations": simulations, transactions })) {
    files.set(number + "/" + file + ".json", encode(value));
  }
  return { comparison, simulations, transactions, sources };
}

const records = rounds.map((number, i) => extract(number, series.rounds[i]));
// Never write a credential until both terminal transactions, expiry, all
// signatures, headers and the full comparison have passed the offline checks.
verifySeries(series, chain, records);
const manifest = { version: 1, network: NETWORK, sourceManifest: digest(sums),
  sources: records.map(r => r.sources), files: Object.fromEntries([...files].map(([name, text]) => [name, digest(text)])) };
mkdirSync(output);
for (const number of rounds) mkdirSync(join(output, number));
for (const [file, text] of files) writeFileSync(join(output, file), text, { flag: "wx" });
writeFileSync(join(output, "manifest.json"), encode(manifest), { flag: "wx" });
console.log("Exported 15 closed RFQs. SHA-256 of manifest.json", digest(encode(manifest)));
