// Offline audit of the raw Testnet RPC records. No signer and no coordinator.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  Address, buildAuthorizationEntryPreimage, hash, Keypair, scValToNative,
  StrKey, Transaction, xdr,
} from "@stellar/stellar-sdk";
import { v21 } from "../lib/exit/market.ts";
import { NETWORK, POOL, USDC, XLM } from "../lib/terms.ts";
import { cancelTree, closeTree, quoteHash, quoteValue } from "../lib/codec.ts";

const load = name => JSON.parse(readFileSync("evidence/" + name + ".json", "utf8"));
const deployment = load("stage2-deployment");
const wasm = readFileSync("evidence/close_quote_guard.wasm");
const hex = data => xdr.encodeBytes(data, "hex");
const id = address => Address.fromScAddress(address).toString();
const decode = v => scValToNative(v);
const { guard, wasmHash } = deployment;
assert.equal(deployment.network, NETWORK);
assert.equal(hex(hash(wasm)), wasmHash);

function transaction(record, success = true) {
  const tx = new Transaction(record.envelopeXdr, NETWORK);
  const meta = xdr.TransactionMeta.fromXdr(record.resultMetaXdr, "base64").value;
  const result = xdr.TransactionResult.fromXdr(record.resultXdr, "base64");
  assert.equal(hex(tx.hash()), record.txHash);
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.signatures.length, 1);
  assert(Keypair.fromPublicKey(tx.source).verify(tx.hash(), tx.signatures[0].signature.toBytes()));
  const [op] = tx.operations;
  assert.equal(op.type, "invokeHostFunction");
  assert.equal(record.status, success ? "SUCCESS" : "FAILED");
  assert.equal(result.result.type, success ? "txSuccess" : "txFailed");
  if (!success) {
    assert(meta.operations.every(o => o.events.length === 0 && o.changes.length === 0));
    return { op, tx, meta };
  }
  const events = meta.operations[0].events;
  const returnValue = meta.sorobanMeta.returnValue;
  const commitment = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue });
  assert.equal(result.result.value[0].value.value.value.toString(), hex(hash(commitment.toXdr())));
  return { op, tx, events, meta, value: decode(returnValue) };
}

const [upload, constructor] = deployment.transactions.map(t => transaction(t));
assert.equal(upload.tx.source, deployment.deployer);
assert.equal(upload.op.func.type, "hostFunctionTypeUploadContractWasm");
assert.deepEqual(Buffer.from(upload.op.func.value), wasm);
assert.equal(hex(upload.value), wasmHash);
assert.equal(constructor.tx.source, deployment.deployer);
assert.equal(constructor.op.func.type, "hostFunctionTypeCreateContractV2");
const create = constructor.op.func.value;
assert.equal(create.executable.wasmHash.toString(), wasmHash);
assert.equal(id(create.contractIdPreimage.value.address), deployment.deployer);
assert.deepEqual(create.constructorArgs.map(decode), [POOL, USDC, XLM]);
assert.equal(constructor.value, guard);
assert.deepEqual(deployment.config, { pool: POOL, debt_asset: USDC, collateral_asset: XLM, debt_index: 3 });
const instance = xdr.LedgerEntryData.fromXdr(deployment.instance, "base64").value;
assert.equal(id(instance.contract), guard);
assert.equal(instance.val.instance.executable.wasmHash.toString(), wasmHash);
const [config] = instance.val.instance.storage;
assert.equal(decode(config.key), "CONFIG");
assert.deepEqual(decode(config.val), deployment.config);
assert(deployment.liveUntil > deployment.checkedAt);
console.log("Verified upload bytes, deployment, constructor arguments, executable and immutable pins.", guard);

// The second instance used the previously uploaded Guard executable.
const instanceBytes = readFileSync("evidence/v21-guard-6424626.json");
assert.equal(hex(hash(instanceBytes)), "069e844ce8085f9b5005ab49fddf2edc31d6f1d72031a6dec4687e96e84875d1");
const record = JSON.parse(instanceBytes.toString("utf8"));
assert.equal(record.txHash, "fff4cb2ebef483650b6371062a4688a669dce2becd7394672587115f2ee919ae");
assert.equal(record.ledger, 6424626);
const init = transaction(record);
assert.equal(init.op.func.type, "hostFunctionTypeCreateContractV2");
const setup = init.op.func.value;
assert.equal(id(setup.contractIdPreimage.value.address), init.tx.source);
assert.equal(v21.guardHash, wasmHash);
assert.equal(setup.executable.wasmHash.toString(), wasmHash);
assert.deepEqual(setup.constructorArgs.map(decode), [v21.pool, USDC, XLM]);
assert.equal(init.value, v21.guard);
const created = init.meta.operations[0].changes.filter(c => c.type === "ledgerEntryCreated" &&
  c.value.data.type === "contractData" && c.value.data.value.key.type === "scvLedgerKeyContractInstance");
assert.equal(created.length, 1);
const fresh = created[0].value.data.value;
assert.equal(id(fresh.contract), v21.guard);
assert.equal(fresh.val.instance.executable.wasmHash.toString(), wasmHash);
assert.deepEqual(fresh.val.instance.storage.map(x => [decode(x.key), decode(x.val)]),
  [["CONFIG", { pool: v21.pool, debt_asset: USDC, collateral_asset: XLM, debt_index: v21.debtIndex }]]);
console.log("Verified V2.1 Guard creation and immutable pool, assets and debt index.", v21.guard);

const proof = load("stage2-verification");
assert.equal(proof.guard, guard);
assert.equal(proof.network, NETWORK);
assert.equal(proof.wasmHash, wasmHash);
assert.deepEqual(proof.config, deployment.config);
assert.equal(new Set([proof.borrower, proof.dealer, proof.feeAccount]).size, 3);

function auth(entry, terms, method) {
  const credential = entry.credentials;
  assert.equal(credential.type, "sorobanCredentialsAddressV2");
  const who = id(credential.value.address);
  assert([terms.dealer, terms.borrower].includes(who));
  assert.equal(credential.value.signatureExpirationLedger, terms.expiryLedger);
  const role = who === terms.dealer ? "dealer" : "borrower";
  const expected = method === "cancel_quote" ? cancelTree(terms) : closeTree(terms, role);
  assert(entry.rootInvocation.equals(expected));
  const signatures = decode(credential.value.signature);
  assert.equal(signatures.length, 1);
  const [{ public_key, signature }] = signatures;
  assert.equal(StrKey.encodeEd25519PublicKey(public_key), who);
  const preimage = buildAuthorizationEntryPreimage(entry, terms.expiryLedger, NETWORK);
  assert(Keypair.fromPublicKey(who).verify(hash(preimage.toXdr()), signature));
  return role;
}

function identical(before, after) {
  assert.deepEqual(before.borrower, after.borrower);
  assert.deepEqual(before.dealer, after.dealer);
  assert.equal(before.debtShares, after.debtShares);
  assert.equal(before.collateralShares, after.collateralShares);
  assert(before.positionXdr);
  assert.equal(before.positionXdr, after.positionXdr);
}

const { cancellation, settlement, failures } = proof;
const order = ["loan", "missing-borrower", "missing-dealer", "impossible-payout",
  "cancel_quote", "execute-cancelled", "execute_close", "replay"];
assert.deepEqual(proof.transactions.map(t => t.label), order);
const reasons = new Map([
  ["missing-borrower", "scecInvalidAction"], ["missing-dealer", "scecInvalidAction"],
  ["impossible-payout", 11], ["execute-cancelled", 8], ["replay", 7],
]);
assert.equal(failures.length, reasons.size);
const loan = transaction(proof.transactions[0]);
assert.equal(loan.tx.source, proof.borrower);
assert.equal(id(loan.op.func.value.contractAddress), POOL);
assert.equal(loan.value.liabilities[3], BigInt(settlement.terms.debtShares));
assert.equal(cancellation.status, "Cancelled");
assert.equal(settlement.status, "Settled");
assert.notEqual(cancellation.hash, settlement.hash);
identical(cancellation.before, cancellation.after);
identical(settlement.signedAt, settlement.before);
for (const row of proof.transactions.slice(1)) {
  const error = reasons.get(row.label);
  const { op, tx, meta, events, value } = transaction(row, !error);
  assert.equal(tx.source, proof.feeAccount);
  const cancel = row.label === "cancel_quote";
  const method = cancel ? "cancel_quote" : "execute_close";
  const record = ["execute_close", "replay"].includes(row.label) ? settlement : cancellation;
  const terms = row.label === "impossible-payout" ? proof.impossible : record.terms;
  const fn = op.func.invokeContract;
  assert.equal(id(fn.contractAddress), guard);
  assert.equal(fn.functionName.toString(), method);
  assert(fn.args.length === 1 && fn.args[0].equals(quoteValue(terms)));
  assert(row.ledger <= terms.expiryLedger);
  const roles = op.auth.map(e => auth(e, terms, method)).sort();
  assert.deepEqual(roles, cancel || row.label === "missing-borrower" ? ["dealer"] :
    row.label === "missing-dealer" ? ["borrower"] : ["borrower", "dealer"]);
  if (error) {
    const failure = failures.find(f => f.label === row.label);
    assert.equal(failure.txHash, row.txHash);
    assert.equal(failure.ledger, row.ledger);
    assert.equal(failure.status, error === 7 ? "Settled" : error === 8 ? "Cancelled" : "Open");
    identical(failure.before, failure.after);
    assert.deepEqual(meta.diagnosticEvents.map(d => d.toXdr("base64")), row.diagnosticEventsXdr);
    const errors = meta.diagnosticEvents.flatMap(d => d.event.body.value.topics)
      .filter(t => t.type === "scvError").map(t => t.value);
    assert(errors.some(e => e.type === "sceContract" ? e.value === error :
      e.type === "sceAuth" && e.value.name === error), "Missing failure diagnostic: " + row.label);
  } else {
    assert.equal(record.hash, quoteHash(terms));
    assert.equal(record.updated, row.ledger);
    assert(record.liveUntil > row.ledger);
    assert.equal(hex(value), record.hash);
    const guardEvents = events.filter(e => e.contractId && StrKey.encodeContract(e.contractId.toBytes()) === guard);
    assert.equal(guardEvents.length, 1);
    const { topics, data } = guardEvents[0].body.value;
    assert.equal(decode(topics[0]), cancel ? "QuoteCancelled" : "QuoteSettled");
    assert.equal(hex(decode(topics[1])), record.hash);
    const facts = decode(data);
    assert.equal(facts.ledger, row.ledger);
    assert.equal(facts.dealer, proof.dealer);
    assert.equal(facts.borrower, proof.borrower);
    assert.equal(facts.pool, POOL);
    if (!cancel) {
      assert.equal(facts.exact_debt_spent, BigInt(record.spent));
      assert.equal(facts.exact_collateral_payout, BigInt(record.payout));
    }
  }
  console.log(row.label, error ? "Finalized on-chain failure" : row.status, row.ledger, error ?? record.status, row.txHash);
}
const { signedAt, before, after, spent, payout, refund, terms } = settlement;
assert(before.ledger >= signedAt.ledger + 5);
assert(BigInt(before.debt) > BigInt(signedAt.debt));
assert(BigInt(spent) >= BigInt(before.debt));
assert.equal(BigInt(spent) + BigInt(refund), BigInt(terms.cap));
assert(BigInt(refund) > 0n && BigInt(spent) > 0n);
assert.equal(payout, terms.payout);
assert.equal(BigInt(after.dealer.xlm) - BigInt(before.dealer.xlm), BigInt(payout));
assert.equal(BigInt(before.dealer.usdc) - BigInt(after.dealer.usdc), BigInt(spent));
assert.equal(after.debtShares, "0");
assert.equal(after.debt, "0");
assert.equal(before.borrower.usdc, "0");
assert.equal(after.borrower.usdc, "0");
console.log("Verified both signatures, exact payout, refund, debt clearance and unchanged state on all five rejections.");
