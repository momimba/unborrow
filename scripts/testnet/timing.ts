type Stage = { step: string; at: number };

// Loaded before the first navigation by Playwright. Keep only stage names and
// monotonic times, never worker messages, XDR or account material.
export function observeStages() {
  const stages: Stage[] = [];
  Object.defineProperty(window, "sandboxStages", { value: stages });
  new MutationObserver(() => {
    const step = document.querySelector<HTMLElement>("main [data-step]")?.dataset.step;
    if (step && stages.at(-1)?.step !== step) stages.push({ step, at: performance.now() });
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-step"] });
}

export function stageDurations(stages: Stage[]) {
  const first = (step: string) => stages.find(s => s.step === step)?.at;
  // A warm miss first checks the pool, then enters the cold funding stages.
  // Include that lookup in total preparation and start quote work after the loan.
  const start = stages.find(s => s.step === "fund" || s.step === "sign")?.step ?? "fund";
  const draft = stages.find(s => s.step === "sign" && s.at >= (first("loan") ?? 0))?.at;
  const duration = (from: string, to: string) => {
    const start = first(from), end = first(to);
    if (start !== undefined && end !== undefined && start <= end) return Math.round(end - start);
  };
  return {
    funding: duration("fund", "trust"),
    trustlinesAndFaucets: duration("trust", "loan"),
    openingLoan: draft !== undefined && first("loan") !== undefined ? Math.round(draft - first("loan")!) : undefined,
    quotePreparation: draft !== undefined && first("review") !== undefined ? Math.round(first("review")! - draft) : undefined,
    accrualWait: duration("wait", "close"),
    totalPreparation: duration(start, "review"),
    selections: stages.flatMap(({ step, at }, i) => step === "selecting" && stages[i + 1]?.step === "review"
      ? [Math.round(stages[i + 1].at - at)] : []),
    finalChecksAndSigning: duration("signing", "checking"),
    networkConfirmation: duration("checking", "verify"),
    balanceVerification: duration("verify", "receipt"),
    receiptVerification: duration("receipt", "done"),
    totalConfirmation: duration("signing", "done"),
    includingComparison: duration(start, "done"),
  };
}
