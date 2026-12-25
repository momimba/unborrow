// Test entry point, bundled in memory by Playwright and run only in a page.
// The app never imports this module. The separate Sandbox has no test bridge.
import { authorizeEntry, Keypair, nativeToScVal, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { checkCloseTx, decodeEntry, insertDealer, verifyDraft, verifySigned } from "../lib/auth.ts";
import { call, cancelQuote, openLoan, type Prepared, prepareAccount, review, reviewForSigning } from "../lib/client.ts";
import { unchanged } from "../lib/chain.ts";
import { txId, verifyEnvelope } from "../lib/proof.ts";
import { submit } from "../lib/submit.ts";
import { check, MIN_CLOSES, NETWORK, type Quote } from "../lib/terms.ts";

function expectMismatch(action: () => unknown) {
  try { action(); }
  catch (e) {
    if (e instanceof Error && e.message.includes("invocation mismatch")) return;
    throw e;
  }
  throw new Error("Changed transfer was not rejected.");
}

function browserSigner() {
  check(location.origin === "http://127.0.0.1:3000", "Only the local Testnet app may run this check.");
  const key = Keypair.random();
  const address = key.publicKey();
  const report = () => {};
  let pending: { q: Quote; prepared: Prepared } | undefined;
  async function prepare(id: string) {
    const path = "/api/quotes/" + id;
    const { quote: q } = await call<{ quote: Quote }>(path);
    check(q.terms.borrower === address && q.signedAt, "Missing borrower observation.");
    for (let i = 0; i < 36; i++) {
      const { ledger } = await call<{ ledger: number }>(path);
      if (ledger >= q.signedAt.ledger + MIN_CLOSES) break;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    const prepared = await call<Prepared>(path, { action: "prepare" });
    review(q, prepared);
    return { q, prepared };
  }
  async function expectBlocked(q: Quote, prepared: Prepared, reason: string) {
    // The local review still succeeds on this once-valid cached transaction.
    review(q, prepared);
    try { await reviewForSigning(q, prepared); }
    catch (e) {
      if (e instanceof Error && e.message.includes(reason)) return;
      throw e;
    }
    throw new Error("A terminal quote reached the signing boundary.");
  }
  const sign = async (tx: Transaction, who: string) => {
    check(who === address && tx.networkPassphrase === NETWORK, "Wrong Testnet signer.");
    const signed = new Transaction(tx.toXdr(), NETWORK);
    signed.sign(key);
    verifyEnvelope(signed, address);
    return signed;
  };
  return {
    address,
    setup: (role: "dealer" | "borrower") => prepareAccount(address, role, report, sign),
    open: (dealer: string) => openLoan(address, dealer, report, sign),
    async quote(borrower: string) {
      const { quote } = await call<{ quote: Quote }>("/api/quotes", { borrower, dealer: address });
      const entry = verifyDraft(quote);
      const signed = await authorizeEntry(entry, key, quote.terms.expiryLedger, NETWORK);
      const signedEntry = signed.toXdr("base64");
      const path = "/api/quotes/" + quote.id;
      const response = await call<{ quote: Quote }>(path, { action: "sign", signedEntry });
      check(response.quote.signedEntry === signedEntry, "Stored XDR changed.");
      verifySigned(response.quote);
      return quote.id;
    },
    async cancel(id: string) {
      const { quote } = await call<{ quote: Quote }>("/api/quotes/" + id);
      const cancelled = await cancelQuote(quote, address, report, sign);
      check(cancelled.state === "CANCELLED" && cancelled.cancellation, "Cancellation missing.");
      const c = cancelled.cancellation;
      unchanged(c.before, c.after, BigInt(c.fee));
      return c;
    },
    async holdReview(id: string) { pending = await prepare(id); },
    async attempt(id: string) {
      const path = "/api/quotes/" + id;
      const { quote } = await call<{ quote: Quote }>(path);
      check(quote.terms.borrower === address && quote.state === "CANCELLED", "Expected a cancelled quote.");
      check(pending?.q.id === id, "Expected a cached borrower review.");
      await expectBlocked(pending.q, pending.prepared, "cancelled (#8)");
      let rejected = false;
      try { await call(path, { action: "prepare" }); }
      catch (e) { rejected = e instanceof Error && e.message.includes("RPC simulation") && e.message.includes("Quote cancelled (#8)"); }
      check(rejected, "Cancelled execution was not rejected.");
      const { quote: checked } = await call<{ quote: Quote }>(path);
      check(checked.state === "CANCELLED" && checked.rejection && !checked.proof, "Missing guard rejection.");
      unchanged(checked.rejection.before, checked.rejection.after);
      return checked.rejection;
    },
    async settle(id: string) {
      const path = "/api/quotes/" + id;
      const { q, prepared } = await prepare(id);
      check(q.signedAt, "Missing signing observation.");
      const tx = review(q, prepared);
      // Exercise the server-side insertion guard and the independent review.
      // Keep every parent identical and change just one raw unit in the leaf.
      const op = tx.operations[0];
      check(op.type === "invokeHostFunction" && op.auth, "Missing authorizations.");
      const source = op.auth.find(e => e.credentials.type === "sorobanCredentialsSourceAccount");
      check(source, "Missing borrower source.");
      const raw = TransactionBuilder.cloneFrom(tx, { networkPassphrase: NETWORK }).clearOperations()
        .addOperation(Operation.invokeHostFunction({ func: op.func })).build();
      const fresh = decodeEntry(prepared.freshDealer);
      checkCloseTx(insertDealer(raw, [source, fresh], q), q);
      const leaf = fresh.rootInvocation.subInvocations[0].subInvocations[0];
      check(leaf.function.type === "sorobanAuthorizedFunctionTypeContractFn", "Missing token transfer.");
      leaf.function.contractFn.args[2] = nativeToScVal(BigInt(q.terms.cap) + 1n, { type: "i128" });
      expectMismatch(() => insertDealer(raw, [source, fresh], q));
      expectMismatch(() => review(q, { ...prepared, freshDealer: fresh.toXdr("base64") }));
      expectMismatch(() => verifySigned({ ...q, terms: { ...q.terms, payout: String(BigInt(q.terms.payout) + 1n) } }));
      // A competing tab may refresh the resource estimate before confirmation.
      await call<Prepared>(path, { action: "prepare" });
      const signed = await sign(await reviewForSigning(q, prepared), address);
      checkCloseTx(signed, q);
      const receipt = await submit(signed, report);
      check(receipt.txHash === txId(tx), "Transaction hash changed.");
      const { quote } = await call<{ quote: Quote }>(path, { action: "confirm", hash: receipt.txHash });
      check(quote.signedEntry === q.signedEntry && quote.proof && quote.before, "Proof mismatch.");
      await expectBlocked(q, prepared, "already settled (#7)");
      return { id, status: quote.state, proof: quote.proof, start: q.signedAt, before: quote.before };
    },
  };
}

declare global {
  interface Window { testAccount: ReturnType<typeof browserSigner> }
}
window.testAccount = browserSigner();
