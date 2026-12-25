import type { rpc, Transaction } from "@stellar/stellar-sdk";
import { server } from "../../lib/chain.ts";
import { call } from "../../lib/client.ts";
import { quoteHash } from "../../lib/codec.ts";
import type { Comparison, OfferIssue } from "../../lib/competition.ts";
import { confirmed, decodeReceipt, txId } from "../../lib/proof.ts";
import { checkDebit, sameNetworkFee } from "../../lib/sandbox-fee.ts";
import type { Receipt } from "../../lib/receipts.ts";
import { submit, waitForTransaction } from "../../lib/submit.ts";
import { check, type Proof, type Quote } from "../../lib/terms.ts";
import type { Tracking as WarmAttempt } from "../../lib/warm/settlement.ts";

export type SetupIssue = OfferIssue | "quota" | "limited" | "capacity" | "recovery";
type Setup = {
  step: "ready" | "fund" | "trust" | "loan" | "sign" | "wait" | "close" | "failed";
  reason?: SetupIssue;
  loan?: string;
  quote?: Quote;
  ledger?: number;
  accruedDebt?: string;
  hash?: never;
  result?: never;
};

export type Choice = { select: string } | { confirm: string; approvedFee: string } | "refresh";
export type Review = {
  step: "review" | "selecting" | "signing";
  loan: string;
  quote: Quote;
  comparison: Comparison;
  selected?: string;
  hash?: never;
  result?: never;
};

type Attempt = { loan: string; quote: Quote; hash: string; maxFee: string; submitted?: boolean };
type Tracking = Attempt & {
  step: "checking" | "pending" | "rejected" | "tx-failed";
  ledger?: number;
  result?: never;
};
type Closed = Attempt & { result: ReturnType<typeof decodeReceipt>; proof?: Proof; linked?: boolean };
type Verification = Closed & { step: "verify" | "receipt" | "unavailable" | "done" };

export type Progress = Setup | Review | Tracking | Verification;
export type Retry = (Tracking & { step: "pending" }) | (Verification & { step: "unavailable" });
type Report = (data: Progress) => void;

function finalize(attempt: Attempt, record: rpc.Api.GetSuccessfulTransactionResponse): Closed {
  const { hash, quote, loan, maxFee } = attempt;
  check(record.status === "SUCCESS" && record.txHash === hash && quote.pendingHash === hash &&
    quote.sandbox?.before.loan.txHash === loan && quote.simulationLedger && record.ledger > quote.simulationLedger,
    "Settlement does not match the reviewed Sandbox attempt.");
  // Decode the signed guard call and the actual Blend position change, including
  // the original dealer authorization. A successful RPC status alone cannot close the UI.
  const result = decodeReceipt(record, quote);
  check(!result.networkFee.feeBump && BigInt(result.networkFee.debitStroops) <= BigInt(maxFee) &&
    result.quoteHash === quoteHash(quote.terms) && result.residualShares === "0" && result.residualDebt === "0",
    "Unverified settlement or residual debt.");
  return { ...attempt, result };
}

function checkBalances({ result, hash, proof, quote }: Closed) {
  const before = quote.before;
  const after = proof?.after;
  // The Sandbox borrower pays the network fee. Require the complete pair of
  // matching wallet changes before showing a balance snapshot or a receipt link.
  check(proof && before && after?.borrower && after.dealer &&
    proof.txHash === hash && proof.quoteHash === result.quoteHash && proof.ledger === result.ledger &&
    proof.payout === result.payout && proof.debtSpent === result.debtSpent && proof.refund === result.refund &&
    proof.fee === result.fee && sameNetworkFee(proof.networkFee, result.networkFee) &&
    after.ledger >= result.ledger && after.collateralShares === result.collateral.sharesLeft &&
    after.debtShares === "0" && after.debt === "0" && after.borrower.usdc === "0" &&
    result.networkFee.payer === quote.terms.borrower &&
    BigInt(before.borrower.xlm) - BigInt(after.borrower.xlm) === BigInt(result.fee) &&
    BigInt(before.dealer.usdc) - BigInt(after.dealer.usdc) === BigInt(result.debtSpent) &&
    BigInt(after.dealer.xlm) - BigInt(before.dealer.xlm) === BigInt(result.payout), "Account proof mismatch.");
}

async function verifyReceipt(closed: Closed, report: Report) {
  const { result, hash } = closed;
  checkBalances(closed);
  report({ ...closed, step: "receipt" });
  const receipt = await call<Receipt>("/api/receipts/" + hash);
  check(receipt.txHash === hash && receipt.quoteHash === result.quoteHash && receipt.ledger === result.ledger &&
    quoteHash(receipt.terms) === result.quoteHash &&
    receipt.residualDebt === result.residualDebt && receipt.residualShares === result.residualShares &&
    receipt.payout === result.payout && receipt.debtSpent === result.debtSpent && receipt.refund === result.refund &&
    receipt.collateral.remaining === result.collateral.remaining && receipt.fee === result.fee &&
    sameNetworkFee(receipt.networkFee, result.networkFee),
    "Public receipt mismatch.");
  report({ ...closed, step: "done" });
}

// Only the first run can send a signed transaction or persist a confirmation.
// The existing submit helper reports a matching PENDING response distinctly
// from a local hash, dropped response, duplicate or unrecognized response.
export async function submitSettlement(signed: Transaction, quote: Quote, loan: string, report: Report,
  transient: boolean | undefined, approvedFee: string) {
  checkDebit(signed, approvedFee);
  const hash = txId(signed);
  check(hash === quote.pendingHash, "Wrong signed Sandbox transaction.");
  const attempt: Attempt = { loan, quote, hash, maxFee: signed.fee };
  report({ ...attempt, step: "checking" });
  let record;
  try {
    record = await submit(signed, message => {
      if (message !== `Waiting for Testnet confirmation of ${hash}.`) return;
      attempt.submitted = true;
      report({ ...attempt, step: "checking" });
    });
  } catch (error) {
    // These are the two hash-bound terminal responses from lib/submit. All
    // other errors (including timeouts and changed wording) fail closed to a read.
    const message = error instanceof Error ? error.message : "";
    const failed = message.match(new RegExp(`^Testnet transaction ${hash} failed at ledger (\\d+):`));
    if (failed) return report({ ...attempt, step: "tx-failed", ledger: Number(failed[1]) });
    if (message.startsWith(`Testnet rejected ${hash}: ERROR `)) return report({ ...attempt, step: "rejected" });
    return report({ ...attempt, step: "pending" });
  }

  return verifyFinalized(attempt, record, report, transient);
}

// Warm Sandbox only. The browser never has a borrower key or a signed
// envelope. Even an ambiguous response takes the read-only original-hash path.
export async function trackWarm(result: WarmAttempt, report: Report) {
  const { quote, hash, maxFee, submitted } = result;
  const loan = quote.sandbox?.before.loan.txHash;
  check(loan && quote.sandbox?.warm && quote.pendingHash === hash && /^[a-f0-9]{64}$/.test(hash),
    "Wrong Sandbox attempt.");
  const attempt = { loan, quote, hash, maxFee, submitted };
  if (result.kind === "rejected") return report({ ...attempt, step: "rejected" });
  report({ ...attempt, step: "checking" });
  let record;
  try {
    record = await waitForTransaction(hash, submitted, 800);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const failed = message.match(new RegExp(`^Testnet transaction ${hash} failed at ledger (\\d+):`));
    if (failed) return report({ ...attempt, step: "tx-failed", ledger: Number(failed[1]) });
    return report({ ...attempt, step: "pending" });
  }
  return verifyFinalized(attempt, record, report);
}

async function verifyFinalized(attempt: Attempt, record: rpc.Api.GetSuccessfulTransactionResponse,
  report: Report, transient = false) {
  const { quote } = attempt;
  const closed = finalize(attempt, record);
  report({ ...closed, step: "verify" });
  if (transient) {
    const { proof } = await confirmed(quote);
    return verifyReceipt({ ...closed, proof, linked: false }, report);
  }
  return verifyStored(closed, report);
}

async function verifyStored(closed: Closed, report: Report) {
  const { quote, hash, loan } = closed;
  const warm = !!quote.sandbox?.warm;
  const path = warm ? "/api/sandbox" : "/api/quotes/" + encodeURIComponent(quote.id);
  const { quote: saved } = await call<{ quote: Quote }>(path, { action: warm ? "verify" : "confirm", hash });
  // confirm() verifies both wallet deltas against this prepared transaction.
  check(saved.state === "SETTLED" && saved.id === quote.id && saved.signedEntry === quote.signedEntry &&
    saved.pendingHash === hash && saved.sandbox?.before.loan.txHash === loan &&
    saved.sandbox.after?.txHash === hash && saved.sandbox.after.residualShares === "0" &&
    saved.sandbox.after.residualDebt === "0", "Unavailable settlement evidence.");
  await verifyReceipt({ ...closed, proof: saved.proof, linked: true }, report);
}

// No keys, signing or submission on this path. Reuse a verified proof after a
// failed receipt read. A warm hash awaiting finalization must still go through
// the same idempotent verification and archive step as an uninterrupted close.
export async function recheck(previous: Retry, report: Report) {
  const { hash, quote } = previous;
  let closed: Closed;
  if (previous.step === "pending") {
    const record = await server.getTransaction(hash);
    if (record.txHash !== hash || record.status === "NOT_FOUND") return report(previous);
    if (record.status === "FAILED") return report({ ...previous, step: "tx-failed", ledger: record.ledger });
    closed = finalize(previous, record);
    report({ ...closed, step: "verify" });
  } else {
    closed = previous;
  }
  if (!closed.proof && quote.sandbox?.warm) return verifyStored(closed, report);
  const proof = closed.proof ?? (await confirmed(quote)).proof;
  await verifyReceipt({ ...closed, proof }, report);
}
