import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  Address, buildAuthorizationEntryPreimage, hash, Keypair, Networks, scValToNative,
  StrKey, Transaction, xdr,
} from "@stellar/stellar-sdk";

function verifyBaseline(source) {
  const { network, quote: q, transactions } = JSON.parse(readFileSync(`evidence/stage1-${source}.json`));
  const { borrower, dealer, debtShares, payout, cap, expiryLedger } = q.terms;
  const { signedAt, before, proof } = q;
  const guard = "CBBXNLUDLN7C4MZ534SEJ7ZYEEYLLOD54ZDA6FAAKHTZBKOXW5JWYFK7";
  assert.equal(network, Networks.TESTNET);
  assert.equal(q.state, "SETTLED");
  assert.equal(transactions.length, source === "freighter" ? 2 : 1);
  const id = addr => Address.fromScAddress(addr).toString();
  const decode = v => scValToNative(v);
  const hex = data => xdr.encodeBytes(data, "hex");

  function verify(raw) {
    const tx = new Transaction(raw.envelopeXdr, network);
    assert.equal(hex(tx.hash()), raw.txHash);
    assert.equal(tx.source, borrower);
    assert.equal(tx.operations.length, 1);
    assert.equal(tx.signatures.length, 1);
    assert(Keypair.fromPublicKey(borrower).verify(tx.hash(), tx.signatures[0].signature.toBytes()));
    const meta = xdr.TransactionMeta.fromXdr(raw.resultMetaXdr, "base64").value;
    const result = xdr.TransactionResult.fromXdr(raw.resultXdr, "base64");
    assert.equal(raw.status, "SUCCESS");
    assert.equal(result.result.type, "txSuccess");
    const events = meta.operations[0].events;
    const returnValue = meta.sorobanMeta.returnValue;
    const success = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue });
    assert.equal(result.result.value[0].value.value.value.toString(), hex(hash(success.toXdr())));
    return { op: tx.operations[0], position: decode(returnValue), events, fee: result.feeCharged };
  }

  if (source === "freighter") {
    const opened = verify(transactions[0]);
    assert.equal(id(opened.op.func.invokeContract.contractAddress), q.terms.pool);
    assert.equal(opened.position.liabilities[3], BigInt(debtShares));
  }
  const settled = transactions.at(-1);
  const { op, position, events, fee } = verify(settled);
  assert.equal(proof.txHash, settled.txHash);
  assert.equal(proof.ledger, settled.ledger);
  assert.deepEqual(position.liabilities, {});
  assert.equal(op.auth.length, 2);
  const signed = op.auth.find(e => e.credentials.type === "sorobanCredentialsAddressV2");
  const cred = signed.credentials.value;
  assert.equal(id(cred.address), dealer);
  assert.equal(cred.signatureExpirationLedger, expiryLedger);
  assert.equal(signed.toXdr("base64"), q.signedEntry);
  const [{ public_key, signature }] = decode(cred.signature);
  assert.equal(StrKey.encodeEd25519PublicKey(public_key), dealer);
  const preimage = buildAuthorizationEntryPreimage(signed, expiryLedger, network);
  assert(Keypair.fromPublicKey(dealer).verify(hash(preimage.toXdr()), signature));
  const root = signed.rootInvocation;
  assert(root.equals(xdr.SorobanAuthorizationEntry.fromXdr(q.unsignedEntry, "base64").rootInvocation));
  assert(root.function.contractFn.equals(op.func.invokeContract));
  assert.equal(id(root.function.contractFn.contractAddress), guard);
  assert.equal(root.function.contractFn.functionName.toString(), "close");
  assert.deepEqual(root.function.contractFn.args.map(decode), [
    borrower, dealer, BigInt(debtShares), BigInt(cap), BigInt(payout), expiryLedger,
  ]);
  const sub = root.subInvocations[0];
  assert.equal(root.subInvocations.length, 1);
  assert.equal(id(sub.function.contractFn.contractAddress), q.terms.pool);
  assert.equal(sub.function.contractFn.functionName.toString(), "submit");
  assert.equal(sub.subInvocations.length, 1);
  const transfer = sub.subInvocations[0].function.contractFn;
  assert.equal(id(transfer.contractAddress), q.terms.debtAsset);
  assert.equal(transfer.functionName.toString(), "transfer");
  assert.deepEqual(transfer.args.map(decode), [dealer, q.terms.pool, BigInt(cap)]);
  const records = events.map(e => ({
    contract: StrKey.encodeContract(e.contractId.toBytes()), topics: e.body.value.topics.map(decode),
    value: decode(e.body.value.data),
  }));
  function event(contract, ...topics) {
    const rows = records.filter(r => r.contract === contract && topics.every((v, i) => r.topics[i] === v));
    assert.equal(rows.length, 1);
    return rows[0].value;
  }
  assert.deepEqual(event(q.terms.pool, "repay", q.terms.debtAsset, borrower), [BigInt(proof.debtSpent), BigInt(debtShares)]);
  assert.equal(event(q.terms.debtAsset, "transfer", dealer, q.terms.pool), BigInt(cap));
  assert.equal(event(q.terms.debtAsset, "transfer", q.terms.pool, dealer), BigInt(proof.refund));
  assert.equal(event(q.terms.collateralAsset, "transfer", q.terms.pool, dealer), BigInt(payout));
  assert(before.ledger >= signedAt.ledger + 5 && proof.ledger > before.ledger && proof.ledger <= expiryLedger);
  for (const state of [signedAt, before, proof.after]) {
    const scale = 10n ** 12n;
    assert.equal((BigInt(state.debtShares) * BigInt(state.dRate) + scale - 1n) / scale, BigInt(state.debt));
    assert.equal(state.borrower.usdc, "0");
  }
  assert(BigInt(before.debt) > BigInt(signedAt.debt));
  assert(BigInt(proof.debtSpent) >= BigInt(before.debt));
  assert.equal(proof.after.debtShares, "0");
  assert.equal(BigInt(before.dealer.usdc) - BigInt(proof.after.dealer.usdc), BigInt(cap) - BigInt(proof.refund));
  assert.equal(BigInt(proof.debtSpent), BigInt(cap) - BigInt(proof.refund));
  assert.equal(BigInt(proof.after.dealer.xlm) - BigInt(before.dealer.xlm), BigInt(payout));
  assert.equal(BigInt(before.borrower.xlm) - BigInt(proof.after.borrower.xlm), fee);
  console.log("Verified baseline envelope, both signatures, encoded terms, events, accrued debt and balance deltas.", proof.txHash);
}

verifyBaseline("freighter");
verifyBaseline("playwright");
