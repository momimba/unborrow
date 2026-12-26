"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { CompactFigures, Digits, Quantity } from "./figures";
import type { RecordedClose } from "./how-it-works";
import OnIceReplay from "./on-ice-replay";
import { Dialog, Tabs } from "./primitives";
import { Field, rawShares } from "./record";
import { useReplayMotion } from "./use-visible-motion";
import shell from "./wallet-picker.module.css";
import styles from "./how-it-works.module.css";

const examples = ["Demo dealers", "On Ice"] as const;
const pathA = "M90 0 V12 C90 48 180 38 180 76 V96";
const pathB = "M270 0 V12 C270 48 180 38 180 76 V96";

const steps = {
  quotes: ["Select Dealer B", "selected"],
  selected: ["Replay settlement", "repayment"],
  repayment: ["Show payout", "payout"],
  payout: ["Show result", "closed"],
  closed: ["Start over", "quotes"],
} as const;
type Frame = keyof typeof steps;

function Competition({ record }: { record: RecordedClose }) {
  const [frame, setFrame] = useState<Frame>("quotes");
  const surface = useReplayMotion(frame);
  const dealer = useRef<HTMLDivElement>(null);
  const selected = frame !== "quotes", closed = frame === "closed";
  const transfer = frame === "repayment" || frame === "payout";
  const [action, next] = steps[frame];

  // A fast second press can arrive while the selection is still sliding in.
  // With reduced motion each leg stays inspectable until the next press.
  async function advance() {
    if (frame === "selected") {
      const docking = dealer.current!.getAnimations({ subtree: true });
      await Promise.allSettled(docking.map(animation => animation.finished));
    }
    setFrame(current => current === frame ? next : current);
  }

  return <CompactFigures icons>
    <section ref={surface} className={styles.demo} aria-label="Recorded Sandbox settlement on Testnet"
      data-stage={transfer ? "transfer" : frame} data-phase={transfer ? frame : undefined}>
      <Link prefetch={false} href={record.receipt}>View receipt</Link>
      <div className={styles.quotes} role="group" aria-label="Dealer payout quotes">
        <div>
          <span>Dealer A</span>
          <Quantity value={record.quoteA} unit="XLM" />
        </div>
        <div ref={dealer} aria-current={selected || undefined}>
          <span>Dealer B</span>
          <Quantity value={record.payout} unit="XLM" />
        </div>
      </div>
      <div className={styles.flow} role="status" aria-atomic="true">
        <svg viewBox="90 0 180 96" preserveAspectRatio="none" fill="none" aria-hidden="true">
          <path d={pathA} className={styles.first} />
          <path d={pathB} className={styles.second} />
          {transfer && <path key={frame} d={pathB} pathLength="1" className={styles.pulse} />}
        </svg>
        {transfer ? <div key={frame} className={styles.leg}
          onAnimationEnd={event => { if (event.target === event.currentTarget) void advance(); }}>
          {frame === "repayment" ?
            <><span>B repays pool</span><Quantity value={record.repaid} unit="USDC" /></> :
            <><span>B receives</span><Quantity value={record.payout} unit="XLM" /></>}
        </div> : <div>
          {closed ? <><span>Dealer B repaid the pool</span><Quantity value={record.repaid} unit="USDC" /></> :
            selected ? <><strong>Dealer B selected</strong><span>B asks for less XLM</span></> : "XLM requested by each dealer"}
        </div>}
      </div>
      <dl className={styles.position} aria-label="Loan position" aria-live="polite" aria-atomic="true">
        <Field label={closed ? "Residual debt" : "Loan debt"}>
          <Quantity value={closed ? record.residual : record.repaid} unit="USDC" compact={closed} />
        </Field>
        <Field label={closed ? "Remaining collateral" : "Collateral"}>
          <Quantity value={closed ? record.remaining : record.collateral} unit="XLM" />
        </Field>
        <Field label="Debt shares"><Digits value={rawShares(closed ? record.sharesLeft : record.shares)} /></Field>
      </dl>
    </section>
    <button type="button" className="button primary wide" onClick={advance}>{action}</button>
  </CompactFigures>;
}

function Replays({ record }: { record: RecordedClose }) {
  const [example, setExample] = useState<typeof examples[number]>(examples[0]);
  return <Tabs items={examples} label="Recorded examples" selected={example} onSelect={setExample}>
    {example === examples[0] ? <Competition record={record} /> : <OnIceReplay example={record.onIce} />}
  </Tabs>;
}

export default function HowItWorksDialog({ record }: { record: RecordedClose }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const dismiss = () => setTrigger(null);
  return <>
    <button type="button" className={styles.trigger} aria-haspopup="dialog"
      onClick={event => setTrigger(event.currentTarget)}>How it works</button>
    {trigger && <Dialog title="How it works" className={shell.picker + " " + styles.dialog}
      trigger={trigger} onClose={dismiss}>
      <Replays record={record} />
    </Dialog>}
  </>;
}
