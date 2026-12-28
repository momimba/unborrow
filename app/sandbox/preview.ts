import { isDeepStrictEqual } from "node:util";
import { StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import { validateAuth, verifySigned } from "../../lib/auth.ts";
import { collateralAfter } from "../../lib/collateral.ts";
import { verifySaved } from "../../lib/receipts.ts";
import { sandboxSettlement, type SandboxProof } from "../../lib/sandbox.ts";
import { check, NETWORK, type Quote, SANDBOX_PAYOUTS } from "../../lib/terms.ts";
import archive from "../../records/receipts/run1-tight.json" with { type: "json" };
import tight from "../../records/sandbox/tight.json" with { type: "json" };
import settlement from "../../records/receipts/blend-v21-rfq-6484338.json" with { type: "json" };
import { demo } from "./demo.ts";
import type { Progress } from "./settlement";

// Development previews and the browser replay share public evidence only.
// Reuse the recorded authorization. No keys, unsigned transaction or submission.
export function sandboxFixture(id: string) {
  const { observations, after, before } = tight;
  const result = verifySaved(after.txHash, archive);
  const { terms } = result;
  const tx = new Transaction(archive.envelopeXdr, NETWORK);
  const op = tx.operations[0];
  check(op.type === "invokeHostFunction" && op.auth, "Missing archived settlement.");
  const entry = validateAuth(op.auth, terms);
  check(entry.credentials.type === "sorobanCredentialsAddressV2", "Missing dealer authorization.");
  const { address, nonce } = entry.credentials.value;
  const unsigned = new xdr.SorobanAuthorizationEntry({
    rootInvocation: entry.rootInvocation,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({
      address, nonce, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
    })),
  });
  const ready = {
    id, state: "DEALER_SIGNED", terms, createdLedger: observations.atDraft.ledger,
    unsignedEntry: unsigned.toXdr("base64"), signedEntry: entry.toXdr("base64"),
    signedAt: observations.signedAt, before: observations.before, simulationLedger: observations.simulationLedger,
  } satisfies Quote;
  verifySigned(ready);
  const sandbox = { before: before as SandboxProof["before"] };
  const proof = { ...result, after: observations.after };
  check(tight.network === NETWORK && tight.quoteHash === result.quoteHash &&
    before.borrower === terms.borrower && before.dealer === terms.dealer && terms.payout === String(SANDBOX_PAYOUTS[1]) &&
    isDeepStrictEqual(sandboxSettlement({ ...ready, sandbox, atDraft: observations.atDraft }, proof), after),
    "Sandbox observations do not match the archived settlement.");

  // Dealer A is an illustrative, unsigned alternative for the read-only comparison.
  // Only Dealer B is represented in the receipt.
  const comparison = {
    ledger: ready.before.ledger, debt: ready.before.debt, debtShares: terms.debtShares,
    expiryLedger: terms.expiryLedger, cap: terms.cap,
    offers: SANDBOX_PAYOUTS.map((payout, i) => ({
      id: i ? id : "other", tieBreaker: i ? result.quoteHash : "other",
      dealer: i ? terms.dealer : StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(42)),
      payout: String(payout), maxFee: tx.fee, simulationLedger: ready.simulationLedger,
      remaining: collateralAfter(BigInt(ready.before.collateralShares), BigInt(ready.before.bRate), payout).remaining,
    })),
  };
  return { ready, sandbox, comparison, result, proof, maxFee: tx.fee, hash: result.txHash, loan: before.loan.txHash };
}

// The receipt verifies Dealer B. The losing offer and both estimates are
// separate observations at the comparison ledger.
function archivedComparison() {
  const { terms, quoteHash } = verifySaved(demo.txHash, settlement);
  const winner = demo.offers[1];
  check(quoteHash === winner.hash && terms.dealer === winner.dealer &&
    terms.payout === winner.payout && terms.expiryLedger === winner.expiryLedger,
    "Sandbox offers do not match the archived settlement.");
  return {
    ledger: demo.ledger, debt: demo.debt, debtShares: terms.debtShares, cap: terms.cap,
    // Both offers must still be valid for comparison.
    expiryLedger: Math.min(...demo.offers.map(o => o.expiryLedger)),
    offers: demo.offers.map(({ hash, dealer, payout, remaining, maxFee }) => ({
      id: hash, tieBreaker: hash, dealer, payout, remaining, maxFee, simulationLedger: demo.ledger,
    })),
  };
}

export const demoComparison = archivedComparison();

export function preview(stage: string): Progress {
  const { ready, sandbox, comparison, result, proof, maxFee, hash, loan } = sandboxFixture("preview-settled");
  if (stage === "running") return { step: "sign", loan };
  const quote = { ...ready, sandbox };
  if (stage === "review") return { step: "review", loan, quote, comparison };
  const attempt = { loan, hash, quote: { ...quote, pendingHash: hash }, maxFee };
  if (stage === "pending") return { ...attempt, step: "pending" };
  if (stage === "confirming") return { ...attempt, step: "checking" };
  return { ...attempt, step: stage === "verifying" ? "receipt" : "done", result, proof, linked: true };
}
