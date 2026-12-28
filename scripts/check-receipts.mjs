// Read-only cross-check. Horizon is a candidate only if its own metadata
// verifies independently. Never complete its response with RPC/archive fields.
import assert from "node:assert/strict";
import { Contract, contract, hash, scValToNative, StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import control from "../records/sandbox/gate2-control.json" with { type: "json" };
import tight from "../records/sandbox/tight.json" with { type: "json" };
import { assertTestnet, checkDeployment, server, verifyContracts } from "../lib/chain.ts";
import { v21 } from "../lib/exit/market.ts";
import { decodeRecordedClose, txId, verifyEnvelope } from "../lib/proof.ts";
import { bundledReceipts, verifySaved } from "../lib/receipts.ts";
import { DEPOSIT, GUARD, GUARD_WASM, ISSUER, NETWORK, POOL, POOL_WASM, PRINCIPAL,
  SANDBOX_DEPOSIT, USDC, usd, XLM } from "../lib/terms.ts";

await assertTestnet();
const pair = await server.getLedgerEntries(new Contract(v21.guard).getFootprint(), new Contract(v21.pool).getFootprint());
verifyContracts(pair, v21);
console.log("Blend V2.1 contracts at ledger", pair.latestLedger);
console.log("Legacy contracts at ledger", await checkDeployment());
const wasm = await server.getContractWasmByContractId(POOL);
assert.equal(xdr.encodeBytes(hash(wasm), "hex"), POOL_WASM);
assert.equal(String(contract.Spec.fromWasm(wasm).errorCases().find(e => e.value === 1205)?.name), "InvalidHf");
const guard = await server.getContractWasmByContractId(GUARD);
assert.equal(xdr.encodeBytes(hash(guard), "hex"), GUARD_WASM);
const method = contract.Spec.fromWasm(guard).funcs().find(m => String(m.name) === "quote_status");
assert.equal(method.inputs.length, 1);
assert.equal(method.inputs[0].type.bytesN.n, 32);
assert.equal(String(method.outputs[0].value.name), "QuoteStatus");
assert.equal(usd.contractId(NETWORK), USDC);

// Do not label an aged-out archive as live or hide a missing in-window transaction.
function outsideHistory(result, ledger) {
  return result.status === "NOT_FOUND" && ledger < result.oldestLedger;
}

// Independently bind each probe to the funded loan and its subsequent close.
// In particular, verify the issuer in the pool-to-dealer transfer event.
for (const [sample, position, deposit, close] of [
  [control, control.before, DEPOSIT, control.subsequentClose],
  [tight.before, tight.observations.atDraft, SANDBOX_DEPOSIT, tight.after],
]) {
  const { borrower, dealer, loan } = sample;
  const [opened, settled] = await Promise.all([server.getTransaction(loan.txHash), server.getTransaction(close.txHash)]);
  if (outsideHistory(opened, loan.ledger) && outsideHistory(settled, close.ledger)) {
    console.log("Historical probe outside RPC history", loan.ledger, close.ledger);
    continue;
  }
  assert.equal(opened.status, "SUCCESS");
  assert.equal(opened.ledger, loan.ledger);
  const tx = new Transaction(opened.envelopeXdr, NETWORK);
  assert.equal(txId(tx), loan.txHash);
  verifyEnvelope(tx, borrower);
  const meta = opened.resultMetaXdr.value;
  assert.equal(meta.sorobanMeta.returnValue.toXdr("base64"), position.positionXdr);
  const movements = meta.operations[0].events.map(event => [
    StrKey.encodeContract(event.contractId.toBytes()), ...event.body.value.topics.map(t => scValToNative(t)),
    scValToNative(event.body.value.data),
  ]);
  assert.deepEqual(movements, [
    [POOL, "supply_collateral", XLM, borrower, [deposit, BigInt(position.collateralShares)]],
    [POOL, "borrow", USDC, borrower, [PRINCIPAL, BigInt(position.debtShares)]],
    [XLM, "transfer", borrower, POOL, "native", deposit],
    [USDC, "transfer", POOL, dealer, "USDC:" + ISSUER, PRINCIPAL],
  ]);
  assert.equal(settled.status, "SUCCESS");
  const result = decodeRecordedClose(settled);
  assert.equal(result.txHash, close.txHash);
  assert.equal(result.ledger, close.ledger);
  assert.equal(result.terms.borrower, borrower);
  assert.equal(result.terms.dealer, dealer);
  assert.equal(result.terms.debtShares, position.debtShares);
  assert.equal(result.collateral.sharesBefore, position.collateralShares);
  console.log(loan.txHash, "opening asset, issuer, position and close verified", close.txHash);
}

let rpcMatches = 0;
for (const saved of bundledReceipts) {
  const { txHash, ledger } = saved;
  const { verificationSource, stellarExpertContractUrl, stellarExpertTxUrl, horizonTxUrl, ...expected } =
    verifySaved(txHash, saved);
  assert.equal(verificationSource, "saved_archive");
  const [response, live] = await Promise.all([
    fetch(horizonTxUrl, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) }),
    server.getTransaction(txHash),
  ]);
  const expired = outsideHistory(live, ledger);
  if (!expired) {
    assert.equal(live.status, "SUCCESS");
    assert.deepEqual(decodeRecordedClose(live), expected);
    rpcMatches++;
  }
  const sources = expired ? "archive, outside RPC history" : "archive = RPC";
  assert.equal(response.status, 200);
  const h = await response.json();
  assert.equal(h.successful, true);
  assert.equal(h.hash, txHash);
  assert.equal(h.ledger, ledger);
  const envelopeXdr = xdr.TransactionEnvelope.fromXdr(h.envelope_xdr, "base64");
  const resultXdr = xdr.TransactionResult.fromXdr(h.result_xdr, "base64");
  assert.equal(txId(new Transaction(envelopeXdr, NETWORK)), txHash);
  assert.equal(envelopeXdr.toXdr("base64"), saved.envelopeXdr);
  assert.equal(resultXdr.toXdr("base64"), saved.resultXdr);
  assert.equal(h.fee_charged, String(resultXdr.feeCharged));
  assert.equal(h.fee_charged, expected.fee);
  if (!h.result_meta_xdr) {
    console.log(txHash, ledger, sources, "Horizon envelope, result and fee only");
    continue;
  }
  const resultMetaXdr = xdr.TransactionMeta.fromXdr(h.result_meta_xdr, "base64");
  const decoded = decodeRecordedClose({ txHash: h.hash, ledger: h.ledger, envelopeXdr, resultXdr, resultMetaXdr });
  assert.ok(decoded.networkFee.rentStroops !== undefined);
  assert.deepEqual(decoded, expected);
  console.log(txHash, ledger, sources, "full Horizon match");
}
console.log("RPC matches", rpcMatches, "of", bundledReceipts.length, "Horizon checks", bundledReceipts.length);
