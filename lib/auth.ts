import {
  Address, buildAuthorizationEntryPreimage, hash, Keypair, nativeToScVal, Operation,
  rpc, scValToNative, StrKey, Transaction, TransactionBuilder, xdr,
} from "@stellar/stellar-sdk";
import {
  check, checkTerms, DEPOSIT, NETWORK, PRINCIPAL,
  type Quote, type Terms, USDC, XLM,
} from "./terms.ts";

import { addr, cancelTree, closeTree, quoteValue, request } from "./codec.ts";
export { addr };

export function openLoanArgs(borrower: string, dealer: string, deposit = DEPOSIT) {
  return [
    addr(borrower), addr(borrower), addr(dealer),
    xdr.ScVal.scvVec([request(2, XLM, deposit), request(4, USDC, PRINCIPAL)]),
  ];
}

export function closeArgs(t: Terms) {
  checkTerms(t);
  return [quoteValue(t)];
}

export function expectedTree(t: Terms, role: "borrower" | "dealer") {
  checkTerms(t);
  return closeTree(t, role);
}

type Entry = xdr.SorobanAuthorizationEntry;
export function decodeEntry(text: string) {
  check(typeof text === "string" && text.length < 8192, "Invalid authorization size.");
  const entry = xdr.SorobanAuthorizationEntry.fromXdr(text, "base64");
  check(entry.toXdr("base64") === text, "Non-canonical authorization XDR.");
  return entry;
}

function dealerCredentials(entry: Entry, terms: Terms) {
  const c = entry.credentials;
  check(c.type === "sorobanCredentialsAddressV2" &&
    Address.fromScAddress(c.value.address).toString() === terms.dealer,
    "Dealer credential address or type mismatch.");
  check(entry.rootInvocation.toXdr("base64") === expectedTree(terms, "dealer").toXdr("base64"),
    "Dealer invocation mismatch. Signed terms, Blend submit or USDC transfer changed.");
  return c.value;
}

export function verifyDraft(q: Quote) {
  const entry = decodeEntry(q.unsignedEntry);
  const c = dealerCredentials(entry, q.terms);
  check(c.signatureExpirationLedger === 0 && c.signature.type === "scvVoid",
    "Expected an unsigned RPC authorization.");
  return entry;
}

export function verifySigned(q: Quote) {
  const original = verifyDraft(q);
  check(q.signedEntry, "Missing dealer authorization.");
  const entry = decodeEntry(q.signedEntry);
  const c = dealerCredentials(entry, q.terms);
  check(c.nonce === dealerCredentials(original, q.terms).nonce &&
    c.signatureExpirationLedger === q.terms.expiryLedger &&
    entry.rootInvocation.equals(original.rootInvocation), "Dealer nonce, expiry or invocation mismatch.");
  return verifyDealer(entry, q.terms);
}

// A signed-out receipt can verify the embedded credential without a draft.
export function verifyDealer(entry: Entry, terms: Terms) {
  dealerCredentials(entry, terms);
  return verifyAddressSignature(entry, terms);
}

// Verify the signature over the entire entry. The caller must separately
// match the invocation to the public market or the pinned historical close.
export function verifyAddressSignature(entry: Entry, terms: Terms) {
  check(entry.credentials.type === "sorobanCredentialsAddressV2" &&
    Address.fromScAddress(entry.credentials.value.address).toString() === terms.dealer,
    "Wrong dealer address credential.");
  const c = entry.credentials.value;
  check(c.signatureExpirationLedger === terms.expiryLedger, "Wrong signature expiry.");
  const signatures = scValToNative(c.signature);
  check(Array.isArray(signatures) && signatures.length === 1,
    "Invalid dealer signature count.");
  const { public_key, signature } = signatures[0];
  const canonical = xdr.ScVal.scvVec([nativeToScVal({ public_key, signature }, {
    type: { public_key: ["symbol", null], signature: ["symbol", null] },
  })]);
  const preimage = buildAuthorizationEntryPreimage(entry, terms.expiryLedger, NETWORK);
  check(c.signature.equals(canonical) && StrKey.encodeEd25519PublicKey(public_key) === terms.dealer &&
    Keypair.fromPublicKey(terms.dealer).verify(hash(preimage.toXdr()), signature),
    "Invalid dealer signature on the Testnet authorization.");
  return entry;
}

export function validateAuth(entries: Entry[], t: Terms) {
  const borrower = entries.find(e => e.credentials.type === "sorobanCredentialsSourceAccount");
  const dealer = entries.find(e => e.credentials.type === "sorobanCredentialsAddressV2");
  check(entries.length === 2 && borrower && dealer, "Expected only borrower source and dealer address authorizations.");
  check(borrower.rootInvocation.equals(expectedTree(t, "borrower")), "Borrower invocation mismatch.");
  dealerCredentials(dealer, t);
  return dealer;
}

function checkCall(tx: Transaction, terms: Terms, cancel: boolean) {
  checkTerms(terms);
  const op = tx.operations[0];
  const root = (cancel ? cancelTree(terms) : expectedTree(terms, "dealer")).function;
  check(tx.networkPassphrase === NETWORK && tx.source === (cancel ? terms.dealer : terms.borrower) &&
    tx.operations.length === 1 && tx.memo.type === "none" && op.type === "invokeHostFunction" &&
    !op.source && op.func.type === "hostFunctionTypeInvokeContract" &&
    root.type === "sorobanAuthorizedFunctionTypeContractFn" && op.func.invokeContract.equals(root.contractFn) &&
    tx.ledgerBounds?.maxLedger === terms.expiryLedger + 1,
    "Guard transaction does not match the reviewed quote.");
  return op.auth ?? [];
}

export function checkCancellation(tx: Transaction, terms: Terms) {
  const auth = checkCall(tx, terms, true);
  check(auth.length === 1 && auth[0].credentials.type === "sorobanCredentialsSourceAccount" &&
    auth[0].rootInvocation.equals(cancelTree(terms)), "Unexpected cancellation authorization.");
}

export function checkSettlement(tx: Transaction, t: Terms) {
  const dealer = validateAuth(checkCall(tx, t, false), t);
  return verifyDealer(dealer, t);
}

export function checkCloseTx(tx: Transaction, q: Quote) {
  const dealer = checkSettlement(tx, q.terms);
  verifySigned(q);
  check(dealer.toXdr("base64") === q.signedEntry, "Original signed dealer authorization was not preserved.");
}

// Authorizations include a nonce key in the footprint. A new recording chooses
// a new nonce, so recompute resources in enforce mode with the original entry.
export function insertDealer(raw: Transaction, recorded: Entry[], q: Quote) {
  const signed = verifySigned(q);
  const fresh = validateAuth(recorded, q.terms);
  check(fresh.rootInvocation.toXdr("base64") === signed.rootInvocation.toXdr("base64"),
    "Dealer invocation mismatch between fresh simulation and signed XDR. Aborted.");
  const op = raw.operations[0];
  check(op.type === "invokeHostFunction" && !op.auth?.length, "Expected a fresh unsigned invocation.");
  const tx = TransactionBuilder.cloneFrom(raw, { networkPassphrase: NETWORK })
    .clearOperations()
    .addOperation(Operation.invokeHostFunction({
      func: op.func, auth: recorded.map(e => e === fresh ? signed : e),
    })).build();
  checkCloseTx(tx, q);
  return tx;
}

export function assembleClose(tx: Transaction, enforced: rpc.Api.SimulateTransactionSuccessResponse, q: Quote) {
  checkCloseTx(tx, q);
  const assembled = rpc.assembleTransaction(tx, enforced).build();
  checkCloseTx(assembled, q);
  return assembled;
}
