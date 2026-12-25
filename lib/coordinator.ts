import { verifySigned } from "./auth.ts";
import { admit } from "./admission.ts";
import { assertTestnet, checkCancelled, draft, prepareCancel, prepareClose, quoteState, readPosition, server, snapshot } from "./chain.ts";
import { confirmed, confirmedCancel, txId } from "./proof.ts";
import { account, check, type Quote } from "./terms.ts";
import { insert, load, type Loaded } from "./store.ts";
import { sandboxSettlement } from "./sandbox.ts";
import { draftPair } from "./sandbox-rfq.ts";
import { saveFinalized } from "./receipt-store.ts";
import { checkDebit } from "./sandbox-fee.ts";

export async function create(borrower: unknown, dealer: unknown, headers: Headers) {
  const from = account(borrower), to = account(dealer);
  check(from !== to, "Borrower and dealer must differ.");
  await admit("quotes", headers, from + "/" + to);
  const q = await draft(from, to);
  await insert(q);
  return q;
}

export async function createSandbox(body: Record<string, unknown>, headers: Headers) {
  const { sandboxLoan, dealers } = body;
  const borrower = account(body.borrower);
  const recipient = account(body.recipient);
  check(typeof sandboxLoan === "string" && /^[a-f0-9]{64}$/.test(sandboxLoan), "Invalid Sandbox loan hash.");
  check(Array.isArray(dealers) && dealers.length === 2, "Two Sandbox dealers required.");
  const pair = dealers.map(account);
  check(new Set([borrower, recipient, ...pair]).size === 4, "Expected independent Sandbox accounts.");
  await admit("quotes", headers, [borrower, ...[...pair].sort()].join("/"), 2);
  const [position] = await Promise.all([readPosition(borrower, pair[0], pair[1]), assertTestnet()]);
  const quotes = await draftPair({ borrower, dealers: pair, recipient, sandboxLoan }, position);
  try {
    await Promise.all(quotes.map(insert));
    return { quotes };
  } catch {
    // A cold Sandbox can finish with its own in-memory Testnet keys during
    // a storage outage. This applies only to already validated public drafts.
    return { quotes, transient: true };
  }
}

export async function read(id: string) {
  return current(await load(id));
}

async function current({ q, save, attempts }: Loaded) {
  if (q.state === "SETTLED" || q.state === "CANCELLED" || q.state === "EXPIRED") return { quote: q };
  const { ledger, state } = await quoteState(q.terms);
  if (state !== "Open") {
    // A wallet may have submitted successfully just before closing its tab.
    // Reconcile by the confirmed transaction, even if the quote has since expired.
    for (const { hash, cancel } of attempts) {
      if (cancel !== (state === "Cancelled")) continue;
      if ((await server.getTransaction(hash)).status === "SUCCESS") {
        return { quote: await confirm(q.id, hash), ledger };
      }
    }
    throw new Error(`Guard reports ${state}. Waiting for the matching RPC transaction record.`);
  }
  if (ledger > q.terms.expiryLedger) return { quote: await save({ ...q, state: "EXPIRED" }), ledger };
  return { quote: q, ledger };
}

export async function sign(id: string, signedEntry: unknown) {
  const { q, save } = await load(id);
  check(q.state === "OPEN" && typeof signedEntry === "string", "Quote is not open for signing.");
  const signed = { ...q, signedEntry };
  verifySigned(signed);
  // Freighter signatures have no timestamp. Record the first consistent
  // Testnet observation immediately on receipt of the verified signature.
  const signedAt = await snapshot(q.terms.borrower, q.terms.dealer);
  check(signedAt.ledger >= q.createdLedger && signedAt.ledger < q.terms.expiryLedger,
    "Quote expired or RPC behind draft.");
  check(signedAt.debtShares === q.terms.debtShares && signedAt.borrower.usdc === "0" &&
    BigInt(signedAt.debt) <= BigInt(q.terms.cap) && BigInt(signedAt.dealer.usdc) >= BigInt(q.terms.cap),
    "Position or balances changed while signing. Request a new quote.");
  return save({ ...signed, state: "DEALER_SIGNED", signedAt });
}

export async function prepare(id: string, cancel = false, reservation?: { quote: Quote; approvedFee: string }) {
  const record = await load(id);
  const { q, save } = record;
  if (q.sandbox?.warm || reservation) check(!cancel && reservation?.quote.sandbox?.warm && q.sandbox?.warm &&
    q.id === reservation.quote.id && q.signedEntry === reservation.quote.signedEntry, "Use the reserved Sandbox session.");
  check(q.state !== "SETTLED", "Quote already settled (#7). No signature requested.");
  if (!cancel && q.state === "CANCELLED") {
    const rejection = await checkCancelled(q);
    await save({ ...q, rejection });
    throw new Error(`RPC simulation at ledger ${rejection.ledger} returned Quote cancelled (#8). No transaction was submitted. Wallet balances and Blend position are unchanged.`);
  }
  check(q.state === "DEALER_SIGNED", "Quote is not available. Refresh to see its current state.");
  // Keep the original version for the conditional save. A competing write
  // must invalidate this review, never get overwritten by it.
  const [{ quote: live }, position] = await Promise.all([
    current(record), readPosition(q.terms.borrower, q.terms.dealer), assertTestnet(),
  ]);
  check(live.state === "DEALER_SIGNED", `Quote is ${live.state.toLowerCase()}. No signature requested.`);
  const prepared = cancel ? await prepareCancel(q, position) : await prepareClose(q, position);
  const { tx, before, simulationLedger } = prepared;
  // An over-budget warm simulation never becomes a candidate pending hash.
  if (reservation) checkDebit(tx, reservation.approvedFee);
  const hash = txId(tx);
  const freshDealer = "freshDealer" in prepared ? String(prepared.freshDealer) : undefined;
  const details = { before, simulationLedger, freshDealer };
  const next = cancel ? { ...q, pendingCancelHash: hash } : { ...q, ...details, pendingHash: hash };
  const quote = await save(next, { hash, cancel, details });
  return { quote, freshDealer, transaction: tx.toXdr() };
}

export async function confirm(id: string, submittedHash: unknown) {
  const { q, save, attempts } = await load(id);
  if (q.state === "SETTLED" || q.state === "CANCELLED") return q;
  check(q.state === "DEALER_SIGNED", "Quote is not pending.");
  const hash = submittedHash ?? q.pendingHash;
  check(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash), "Invalid transaction hash.");
  const row = attempts.find(a => a.hash === hash);
  check(row, "This transaction was not prepared for this quote.");
  const attempt = row.details;
  if (row.cancel) {
    const cancellation = await confirmedCancel(q, hash, attempt.before, attempt.simulationLedger);
    return save({ ...q, state: "CANCELLED", pendingCancelHash: hash, cancellation });
  }
  const settlement = { ...q, ...attempt, pendingHash: hash };
  const { proof, record } = await confirmed(settlement);
  if (q.sandbox) settlement.sandbox = { ...q.sandbox, after: sandboxSettlement(settlement, proof) };
  await saveFinalized(record);
  return save({ ...settlement, state: "SETTLED", proof });
}
