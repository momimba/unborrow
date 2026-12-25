import { useEffect, useLayoutEffect, useState } from "react";
import { quoteHash } from "../../lib/codec.ts";
import { collateralAfter } from "../../lib/collateral.ts";
import type { Receipt } from "../../lib/receipts.ts";
import { checkTerms, type Proof, type Quote } from "../../lib/terms.ts";
import type { Progress } from "./settlement";

type Finalized = Extract<Progress, { result: object }>;
export type Restored = {
  step: "restored";
  hash: string;
  result: Receipt;
  loan?: string;
  quote?: Quote;
  proof?: Proof;
  linked?: boolean;
};
export type Display = Progress | Restored;

// One page session's public observations can supplement a freshly verified
// receipt. They never supply the close itself and are lost on a full reload.
let recent: Finalized | undefined;

export function useRunHistory(data: Progress) {
  useLayoutEffect(() => {
    if (!data.hash || (data.result && data.result.txHash !== data.hash)) return;
    const url = new URL(window.location.href);
    if (url.pathname !== "/sandbox") return;
    if (data.result) recent = data;
    if (url.searchParams.has("tx")) return;
    url.searchParams.set("tx", data.hash);
    // Next's patched native API carries its router tree into the current entry.
    window.history.replaceState(null, "", url);
  }, [data]);
}

function matchingPosition(r: Finalized["result"], run?: Finalized) {
  if (!run || run.hash !== r.txHash || run.result.txHash !== r.txHash || run.result.ledger !== r.ledger ||
    run.result.quoteHash !== r.quoteHash || run.quote.pendingHash !== r.txHash) return;
  const { quote, loan, proof, linked } = run;
  const before = quote.sandbox?.before;
  if (!before || !quote.signedAt || !quote.before || before.loan?.txHash !== loan ||
    before.loan.ledger > before.ledger || before.ledger > quote.signedAt.ledger ||
    quote.signedAt.ledger > quote.before.ledger || quote.before.ledger >= r.ledger ||
    quote.before.positionXdr !== quote.signedAt.positionXdr ||
    before.borrower !== r.terms.borrower || before.dealer !== r.terms.dealer ||
    before.debtAsset?.contract !== r.terms.debtAsset || before.collateralAsset?.contract !== r.terms.collateralAsset ||
    before.pool !== r.terms.pool || before.debtShares !== r.terms.debtShares ||
    before.collateralShares !== r.collateral.sharesBefore || before.payout?.ledger !== before.ledger ||
    before.payout.requestedXlm !== r.payout || before.payout.simulatedXlm !== r.payout ||
    before.payout.status !== (before.payout.error ? "REJECTED" : "ALLOWED") ||
    (before.payout.error && before.payout.error.contract !== r.terms.pool) ||
    quoteHash(quote.terms) !== r.quoteHash) return;
  return { quote, loan, proof, linked };
}

// The same position checks apply during the live handoff and after Back.
// Restored data has already passed these checks against the fresh receipt.
export function observations(data: Display): { quote?: Quote; loan?: string } {
  if (data.step === "restored" || !data.result) return data;
  return matchingPosition(data.result, data) ?? {};
}

export function restoreReceipt(hash: string, receipt: Receipt, run = recent): Restored {
  // GET /api/receipts verifies the signed Testnet XDR. Bind the response to
  // this URL before displaying any result, including after a retry.
  checkTerms(receipt.terms);
  const c = receipt.collateral;
  const expected = collateralAfter(BigInt(c.sharesBefore), BigInt(c.bRate), BigInt(receipt.terms.payout));
  if (receipt.txHash !== hash || !["live_rpc", "saved_archive"].includes(receipt.verificationSource) ||
    receipt.stellarExpertTxUrl !== "https://stellar.expert/explorer/testnet/tx/" + hash ||
    receipt.horizonTxUrl !== "https://horizon-testnet.stellar.org/transactions/" + hash ||
    !Number.isSafeInteger(receipt.ledger) || receipt.ledger <= 0 ||
    receipt.quoteHash !== quoteHash(receipt.terms) || receipt.payout !== receipt.terms.payout ||
    receipt.residualDebt !== "0" || receipt.residualShares !== "0" ||
    c.remaining !== expected.remaining || c.sharesBurned !== expected.sharesBurned || c.sharesLeft !== expected.sharesLeft ||
    receipt.fee !== receipt.networkFee.stroops ||
    ![receipt.debtSpent, receipt.refund, c.sharesBefore, c.bRate, receipt.fee]
      .every(value => typeof value === "string" && /^\d+$/.test(value)) ||
    BigInt(receipt.debtSpent) + BigInt(receipt.refund) !== BigInt(receipt.terms.cap)) {
    throw new Error("Receipt does not match the requested settlement.");
  }
  return { step: "restored", hash, result: receipt, ...matchingPosition(receipt, run) };
}

type Lookup = Restored | { step: "checking" | "delayed" | "invalid" | "unavailable" };

export function useReceiptLookup(hash: string) {
  const valid = /^[0-9a-f]{64}$/.test(hash);
  const [lookup, setLookup] = useState<Lookup>({ step: valid ? "checking" : "invalid" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const patience = setTimeout(() => setLookup({ step: "delayed" }), 6_000);
    const timeout = setTimeout(() => controller.abort(), 25_000);
    function clear() { clearTimeout(patience); clearTimeout(timeout); }
    async function read(): Promise<Lookup> {
      const response = await fetch("/api/receipts/" + hash, { signal, cache: "no-store" });
      if ([202, 408, 429].includes(response.status) || response.status >= 500) return { step: "delayed" };
      if (!response.ok) return { step: "unavailable" };
      try {
        return restoreReceipt(hash, await response.json());
      } catch {
        return { step: "unavailable" };
      }
    }
    // Let an immediately discarded effect abort before opening the request.
    void Promise.resolve().then(read).catch(() => ({ step: "delayed" } as const)).then(next => {
      clear();
      if (!signal.aborted) setLookup(next);
    });
    return () => { clear(); controller.abort(); };
  }, [hash, valid, attempt]);

  function retry() {
    setLookup({ step: "checking" });
    setAttempt(n => n + 1);
  }
  return { lookup, retry };
}
