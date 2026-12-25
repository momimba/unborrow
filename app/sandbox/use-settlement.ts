import { useEffect, useRef, useState } from "react";
import type { Choice, Progress, Retry, SetupIssue } from "./settlement";

function interrupted(current: Progress, reason?: SetupIssue): Progress {
  if (current.result) return { ...current, step: "unavailable" };
  if (current.hash !== undefined) return { ...current, step: "pending" };
  if ("comparison" in current || reason === "recovery") return { step: "failed", reason };
  return { ...current, step: "failed", reason };
}

function isRunning({ step }: Progress) {
  return ["fund", "trust", "loan", "sign", "wait", "close", "selecting", "signing", "checking", "verify", "receipt"].includes(step);
}

export function useSettlement(warm = false) {
  const active = useRef<(() => void) | null>(null);
  const resume = useRef<((choice: Choice) => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [data, setData] = useState<Progress>({ step: "ready" });

  useEffect(() => {
    setReady(true);
    const controller = new AbortController();
    // A cookie is scoped to the API. Only that API can discover whether
    // there is a live reservation to resume after a full page refresh.
    if (warm) void fetch("/api/sandbox", { cache: "no-store", signal: controller.signal })
      .then(r => r.ok ? r.json() : undefined)
      .then(value => {
        if (value?.resume && !controller.signal.aborted && !active.current) start(true);
      }).catch(() => {});
    return () => {
      controller.abort();
      active.current?.();
    };
  }, []);

  function start(restoring = false) {
    if (active.current) return;
    let retry: Retry | undefined;
    if (data.step === "pending") retry = { ...data, step: "pending" };
    else if (data.step === "unavailable") retry = { ...data, step: "unavailable" };
    else if (data.step !== "ready" && data.step !== "failed") return;
    const recovering = data.step === "failed" && data.reason === "recovery";

    let current: Progress = !retry ? { step: warm || restoring || recovering ? "sign" : "fund" } : retry.step === "pending" ?
      { ...retry, step: "checking" } : { ...retry, step: retry.proof ? "receipt" : "verify" };
    setData(current);
    try {
      const job = new Worker(new URL("./settlement.worker.ts", import.meta.url));
      let timer: ReturnType<typeof setTimeout>;
      function dispose() {
        window.removeEventListener("pagehide", stop);
        clearTimeout(timer);
        job.terminate();
        resume.current = null;
        active.current = null;
      }
      function finish(final: Progress) {
        if (active.current !== dispose) return;
        dispose();
        setData(final);
      }
      function stop() {
        finish(interrupted(current, recovering || (warm && current.step === "signing") ? "recovery" : undefined));
      }
      function boundWait() {
        clearTimeout(timer);
        // submit() polls for up to 32 two-second intervals. Bound a stalled
        // transport too, without losing the last hash or a confirmed close.
        if (current.hash) timer = setTimeout(stop, current.result ? 45_000 : 80_000);
        else if (isRunning(current)) timer = setTimeout(stop, current.step === "signing" ? 130_000 : 220_000);
      }
      active.current = dispose;
      window.addEventListener("pagehide", stop);
      job.onerror = event => { event.preventDefault(); stop(); };
      job.onmessageerror = stop;
      job.onmessage = ({ data: next }: MessageEvent<Progress>) => {
        if (active.current !== dispose) return;
        if (next.step === "failed") return finish(interrupted(current, recovering && current.step === "sign" ?
          "recovery" : next.reason));
        if ((current.hash && next.hash !== current.hash) ||
          (current.result && !next.result)) return stop();
        if (next.step === "review") {
          if (current.loan && current.loan !== next.loan) return stop();
          if (next.selected && (!("comparison" in current) || current.step !== "selecting" ||
            current.selected !== next.selected || next.quote.id !== next.selected ||
            !next.comparison.offers.some(o => o.id === next.selected && !o.issue))) return stop();
          current = next;
          boundWait();
          resume.current = choice => {
            if (choice === "refresh") {
              if (!next.comparison.offers.some(o => o.issue)) return;
              current = { step: "sign", loan: next.loan };
            } else if ("select" in choice) {
              if (!next.comparison.offers.some(o => o.id === choice.select && !o.issue)) return;
              current = { ...next, step: "selecting", selected: choice.select };
            } else {
              if (!next.selected || next.selected !== choice.confirm ||
                !next.comparison.offers.some(o => !o.issue && o.id === next.selected && o.maxFee === choice.approvedFee)) return;
              current = { ...next, step: "signing" };
            }
            resume.current = null;
            boundWait();
            setData(current);
            job.postMessage(choice);
          };
          setData(next);
          return;
        }
        if (current.step === "signing" && next.hash &&
          (next.quote.id !== current.selected || next.quote.signedEntry !== current.quote.signedEntry ||
            next.loan !== current.loan)) return stop();
        if (next.step === "done" && current.step !== "receipt") return stop();
        if (next.result) {
          if (!current.result && next.step !== "verify") return stop();
          if (current.hash !== next.result.txHash || next.quote.pendingHash !== current.hash ||
            next.loan !== current.loan || next.quote.id !== current.quote?.id ||
            next.quote.signedEntry !== current.quote?.signedEntry ||
            next.result.residualShares !== "0" || next.result.residualDebt !== "0") return stop();
          if ((next.step === "receipt" || next.step === "done") && next.proof?.txHash !== current.hash) return stop();
        }
        if (!isRunning(next)) return finish(next);
        const changed = next.step !== current.step;
        current = next;
        if (changed) boundWait();
        setData(next);
      };
      boundWait();
      job.postMessage(retry ? { recheck: retry } : restoring || recovering ? "resume" : warm ? "warm" : "run");
    } catch {
      active.current?.();
      setData(interrupted(current, recovering ? "recovery" : undefined));
    }
  }

  return { data, ready, start: () => start(), choose: (choice: Choice) => resume.current?.(choice), running: isRunning(data) };
}
