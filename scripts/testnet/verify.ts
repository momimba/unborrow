// Testnet-only deployment checks. The fee account is independent of both
// parties, so even submitted failures leave their full wallet balances comparable.
import {
  Address, authorizeEntry, Keypair, Operation, rpc, scValToNative, SorobanDataBuilder,
  StrKey, Transaction, xdr,
} from "@stellar/stellar-sdk";
import { server, simulate, snapshot } from "../../lib/chain.ts";
import { openLoan, prepareAccount } from "../../lib/client.ts";
import { verifyEnvelope } from "../../lib/proof.ts";
import {
  CAP, check, DEPOSIT, LIFETIME, MIN_CLOSES, NETWORK, PAYOUT, POOL, type Terms, USDC, XLM,
} from "../../lib/terms.ts";
import { cancelTree, closeTree, quoteHash, quoteValue, randomNonce } from "../../lib/codec.ts";
import { checkGuard, delay, hex, invoke, raw, send, sponsor } from "./common.ts";

const digest = (t: Terms) => xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(t), "hex"));
type Entry = xdr.SorobanAuthorizationEntry;
type Method = "execute_close" | "cancel_quote";
type Parties = { borrower: Keypair; dealer: Keypair };
type TxResult = Awaited<ReturnType<typeof send>>;

function signer(key: Keypair) {
  return async (tx: Transaction, who: string) => {
    check(tx.networkPassphrase === NETWORK && who === key.publicKey(), "Signer mismatch.");
    tx.sign(key);
    verifyEnvelope(tx, who);
    return tx;
  };
}

function operation(t: Terms, auth: Entry[], method: Method = "execute_close") {
  return Operation.invokeContractFunction({ contract: t.guard, function: method, args: [quoteValue(t)], auth });
}

function roleOf(e: Entry, t: Terms) {
  const c = e.credentials;
  check(c.type === "sorobanCredentialsAddressV2", "Expected an AddressV2 authorization.");
  const who = Address.fromScAddress(c.value.address).toString();
  check(who === t.borrower || who === t.dealer, "Unknown authorization.");
  return who === t.dealer ? "dealer" : "borrower";
}

async function signEntries(actors: Parties, t: Terms, unsigned: Entry[], method: Method) {
  const cancel = method === "cancel_quote";
  const roles = unsigned.map(e => roleOf(e, t)).sort();
  check(roles.join() === (cancel ? "dealer" : "borrower,dealer"), "Wrong authorizations.");
  return Promise.all(unsigned.map(e => {
    const role = roleOf(e, t);
    const tree = cancel ? cancelTree(t) : closeTree(t, role);
    check(e.rootInvocation.toXdr("base64") === tree.toXdr("base64"), "Unexpected nested invocation.");
    return authorizeEntry(e, actors[role], t.expiryLedger, NETWORK);
  }));
}

async function prepared(fees: Keypair, actors: Parties, t: Terms, method: Method = "execute_close") {
  const empty = await raw(fees, operation(t, [], method));
  const sim = await simulate(empty, "record");
  check(sim.result.retval.equals(digest(t)), "Unexpected simulated quote digest.");
  const unsigned = sim.result.auth;
  const signed = await signEntries(actors, t, unsigned, method);
  const approved = await raw(fees, operation(t, signed, method));
  const enforced = await simulate(approved, "enforce");
  check(enforced.result.retval.equals(digest(t)), "Enforced result mismatch.");
  return { unsigned, signed, enforced, tx: rpc.assembleTransaction(approved, enforced).build() };
}
type Plan = Awaited<ReturnType<typeof prepared>>;

async function state(fees: Keypair, t: Terms, expected: "Open" | "Cancelled" | "Settled") {
  const [computed, status] = await Promise.all([
    invoke(fees, t.guard, "quote_hash", quoteValue(t)),
    invoke(fees, t.guard, "quote_status", digest(t)),
  ]);
  check(hex(computed) === quoteHash(t) && status.length === 1 && status[0] === expected,
    "quote_hash or quote_status mismatch.");
  if (expected === "Open") return { status: expected };
  const entry = await server.getContractData(t.guard, digest(t));
  check(entry.val.type === "contractData" && scValToNative(entry.val.value.val)[0] === expected &&
    entry.liveUntilLedgerSeq && entry.lastModifiedLedgerSeq && entry.liveUntilLedgerSeq > entry.lastModifiedLedgerSeq,
    "Persistent quote status or TTL mismatch.");
  return { status: expected, updated: entry.lastModifiedLedgerSeq, liveUntil: entry.liveUntilLedgerSeq };
}

function verifyEvent(t: Terms, r: TxResult, name: "QuoteSettled" | "QuoteCancelled") {
  check(r.meta.sorobanMeta?.returnValue?.equals(digest(t)), "Wrong guard return value.");
  const events = r.meta.operations[0].events.filter(e => e.contractId &&
    StrKey.encodeContract(e.contractId.toBytes()) === t.guard);
  check(events.length === 1, "Expected one guard event.");
  const { topics, data } = events[0].body.value;
  check(topics.length === 2 && scValToNative(topics[0]) === name &&
    topics[1].equals(digest(t)), "Wrong event topics.");
  const facts = scValToNative(data);
  check(facts.dealer === t.dealer && facts.borrower === t.borrower &&
    facts.pool === POOL && facts.ledger === r.ledger, "Wrong event data.");
  return facts;
}

async function observe(t: Terms) {
  return snapshot(t.borrower, t.dealer);
}

function unchanged(a: Awaited<ReturnType<typeof observe>>, b: Awaited<ReturnType<typeof observe>>) {
  check(a.positionXdr === b.positionXdr && a.debtShares === b.debtShares &&
    a.collateralShares === b.collateralShares && JSON.stringify(a.borrower) === JSON.stringify(b.borrower) &&
    JSON.stringify(a.dealer) === JSON.stringify(b.dealer), "Balance or position changed during rejection.");
}

// Failed simulations give no usable footprint. Start with a successful enforced
// plan, retaining the same nonce keys. For a different quote replace only its
// persistent status key, then verify the exact rejection before submitting.
async function rejected(fees: Keypair, label: string, t: Terms, auth: Entry[], plan: Plan,
  expected: string, terminal: "Open" | "Cancelled" | "Settled", original = t) {
  const before = await observe(t);
  const base = await raw(fees, operation(t, auth));
  const footprint = new SorobanDataBuilder(plan.enforced.transactionData.build());
  let replaced = false;
  footprint.setReadWrite(footprint.getReadWrite().map(k => {
    if (k.type !== "contractData" || !k.value.contract.equals(new Address(t.guard).toScAddress()) ||
        !k.value.key.equals(digest(original))) return k;
    replaced = true;
    return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: k.value.contract, durability: k.value.durability, key: digest(t),
    }));
  }));
  check(replaced, "Missing status key in footprint.");
  const tx = rpc.assembleTransaction(base, { ...plan.enforced, transactionData: footprint }).build();
  const enforced = await server.simulateTransaction(tx, undefined, "enforce", true);
  check(rpc.Api.isSimulationError(enforced), label + " unexpectedly simulated successfully.");
  const reason = enforced.error.split("\n")[0];
  check(reason.includes(expected), label + " unexpected error " + reason.slice(0, 300));
  const result = await send(fees, label, tx, reason);
  check(result.meta.operations.every(op => !op.events.length && !op.changes.length),
    "Failed invocation committed changes.");
  const after = await observe(t);
  unchanged(before, after);
  const status = await state(fees, t, terminal);
  return { label, txHash: result.txHash, ledger: result.ledger, reason, before, after, ...status };
}

export async function run({ guard, wasmHash }: { guard: string; wasmHash: string }) {
  const fees = await sponsor();
  const deployment = await checkGuard(fees, guard, wasmHash);
  const actors = { borrower: Keypair.random(), dealer: Keypair.random() };
  const borrower = actors.borrower.publicKey();
  const dealer = actors.dealer.publicKey();
  const ignore = () => {};
  await Promise.all([
    prepareAccount(borrower, "borrower", ignore, signer(actors.borrower)),
    prepareAccount(dealer, "dealer", ignore, signer(actors.dealer)),
  ]);
  const opening = await openLoan(borrower, dealer, ignore, signer(actors.borrower));
  const loan = await server._getTransaction(opening);
  check(loan.status === "SUCCESS" && loan.txHash === opening, "Unconfirmed loan.");
  await window.confirmedRecord({ label: "loan", status: loan.status, ledger: loan.ledger, txHash: opening,
    createdAt: loan.createdAt, envelopeXdr: loan.envelopeXdr, resultXdr: loan.resultXdr, resultMetaXdr: loan.resultMetaXdr });

  const first = await snapshot(borrower, dealer);
  check(first.borrower.usdc === "0" && BigInt(first.debtShares) > 0n, "Invalid opening position.");
  const fresh = async (): Promise<Terms> => ({
    guard, borrower, dealer, debtAsset: USDC, collateralAsset: XLM, pool: POOL, debtShares: first.debtShares,
    payout: String(PAYOUT), cap: String(CAP), expiryLedger: (await server.getLatestLedger()).sequence + LIFETIME,
    nonce: randomNonce(),
  });
  const a = await fresh();
  await state(fees, a, "Open");
  const plan = await prepared(fees, actors, a);
  const failures = [];
  for (const role of ["borrower", "dealer"]) {
    const incomplete = plan.signed.filter(e => roleOf(e, a) !== role);
    failures.push(await rejected(fees, "missing-" + role, a, incomplete, plan, "Error(Auth, InvalidAction)", "Open"));
  }
  const impossible = { ...await fresh(), payout: String(2n * DEPOSIT) };
  const altered = plan.unsigned.map(e => new xdr.SorobanAuthorizationEntry({
    credentials: e.credentials, rootInvocation: closeTree(impossible, roleOf(e, a)),
  }));
  const signed = await signEntries(actors, impossible, altered, "execute_close");
  failures.push(await rejected(fees, "impossible-payout", impossible, signed, plan, "Error(Contract, #11)", "Open", a));

  // The execution entries are already signed by both parties before cancellation.
  const beforeCancel = await observe(a);
  const cancellation = await prepared(fees, actors, a, "cancel_quote");
  const cancelled = await send(fees, "cancel_quote", cancellation.tx);
  verifyEvent(a, cancelled, "QuoteCancelled");
  const afterCancel = await observe(a);
  unchanged(beforeCancel, afterCancel);
  const cancelState = await state(fees, a, "Cancelled");
  failures.push(await rejected(fees, "execute-cancelled", a, plan.signed, plan, "Error(Contract, #8)", "Cancelled"));

  const b = await fresh();
  await state(fees, b, "Open");
  const close = await prepared(fees, actors, b);
  const signedAt = await observe(b);
  for (let i = 0; i < 50; i++) {
    if ((await server.getLatestLedger()).sequence >= signedAt.ledger + MIN_CLOSES) break;
    await delay(1500);
  }
  const before = await observe(b);
  unchanged(signedAt, before);
  check(before.ledger >= signedAt.ledger + MIN_CLOSES && BigInt(before.debt) > BigInt(signedAt.debt),
    "Debt did not accrue across five ledger closes.");
  const execution = await raw(fees, operation(b, close.signed));
  const enforced = await simulate(execution, "enforce");
  const settled = await send(fees, "execute_close", rpc.assembleTransaction(execution, enforced).build());
  const facts = verifyEvent(b, settled, "QuoteSettled");
  const after = await observe(b);
  const spent = BigInt(before.dealer.usdc) - BigInt(after.dealer.usdc);
  check(facts.exact_debt_spent === spent && spent >= BigInt(before.debt) && spent < CAP &&
    BigInt(after.dealer.xlm) - BigInt(before.dealer.xlm) === PAYOUT && facts.exact_collateral_payout === PAYOUT &&
    after.borrower.usdc === "0" && after.debt === "0" && after.debtShares === "0", "Settlement mismatch.");
  const settleState = await state(fees, b, "Settled");
  failures.push(await rejected(fees, "replay", b, close.signed, close, "Error(Contract, #7)", "Settled"));
  return {
    ...deployment, feeAccount: fees.publicKey(), borrower, dealer, failures, impossible,
    cancellation: { terms: a, hash: quoteHash(a), ...cancelState, before: beforeCancel, after: afterCancel },
    settlement: { terms: b, hash: quoteHash(b), ...settleState, signedAt, before, after,
      spent: String(spent), refund: String(CAP - spent), payout: String(PAYOUT) },
  };
}
