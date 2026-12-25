"use client";

import Link from "next/link";
import { createContext, useContext, useLayoutEffect, useReducer, useRef, type ReactNode } from "react";
import { Tabs } from "./primitives";
import styles from "./desk-workspace.module.css";

export type DeskRole = "borrower" | "dealer";

const paths = {
  market: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  direct: "M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4",
  inspect: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  refresh: "M20 11a8 8 0 0 0-14-4L3 10m0-6v6h6m-5 3a8 8 0 0 0 14 4l3-3m0 6v-6h-6",
  history: "M3 4v6h6M3 10a9 9 0 1 1 1 7m8-10v5l3 2",
  link: "M9 15l6-6m-5-2 2-2a5 5 0 0 1 7 7l-2 2m-3 3-2 2a5 5 0 1 1-7-7l2-2",
  warning: "M12 8v5m0 3v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  clock: "M12 7v5l3 2m7-2a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
};

export function DeskIcon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

export function DeskSection({ children, standalone }: { children: ReactNode; standalone: boolean }) {
  return <section id="quote-desk" className={styles.desk} data-standalone={standalone} aria-labelledby="desk-title">
    {children}
  </section>;
}

// Changing the mode is local to this desk. A real link still opens the
// standalone route in a new tab, and Back / Forward restore the active mode.
function Modes({ direct }: { direct: boolean }) {
  const bar = useRef<HTMLSpanElement>(null);
  const market = "/#quote-desk", quote = "/quote/direct";
  function navigate(url: string) {
    // The router can commit one frame after the click. Stop an interrupted
    // resize at the visible edge so it cannot keep moving the wrong way.
    const desk = bar.current?.closest("#quote-desk");
    for (const card of desk?.querySelectorAll("[data-moving]") ?? []) {
      for (const animation of card.getAnimations()) {
        if (animation.id !== "desk-resize") continue;
        const time = animation.currentTime;
        animation.pause();
        animation.currentTime = time;
      }
    }
    window.history.pushState(null, "", url);
  }
  useLayoutEffect(() => {
    const line = bar.current!;
    const nav = line.parentElement!;
    const selected = nav.querySelector<HTMLElement>("[aria-current]")!;
    function place() {
      line.style.width = selected.offsetWidth + "px";
      line.style.transform = "translateX(" + selected.offsetLeft + "px)";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [direct]);
  return <nav aria-label="Quote mode" className={styles.modes}>
    <Link href={market} prefetch={false} aria-current={direct ? undefined : "page"}
      onNavigate={event => {
        event.preventDefault();
        if (direct) navigate(market);
      }}>
      <DeskIcon name="market" />Marketplace RFQ
    </Link>
    <Link href={quote} prefetch={false} aria-current={direct ? "page" : undefined}
      onNavigate={event => {
        event.preventDefault();
        if (!direct) navigate(quote);
      }}>
      <DeskIcon name="direct" />Direct quote
    </Link>
    <span ref={bar} aria-hidden="true" className={styles.line} />
  </nav>;
}

// Keep each column at its collapsed height while the other one expands.
// Both native <details> and the shared Accordion close over several frames.
function pairDisclosures(pair: HTMLElement) {
  const observer = new ResizeObserver(settle);
  const desktop = matchMedia("(min-width: 941px)");
  function unlock() {
    observer.disconnect();
    pair.removeAttribute("data-unfolding");
    pair.style.removeProperty("--card-height");
    pair.style.removeProperty("--metrics-height");
  }
  function lock(event: Event) {
    if (!desktop.matches || pair.hasAttribute("data-unfolding")) return;
    if (!(event.target as Element).closest("summary, .accordion > button")) return;
    // Independent columns (such as a tall offer list) have no shared height to lock.
    if (getComputedStyle(pair).alignItems === "start") return;
    const metrics = pair.querySelector("[data-desk-metrics]");
    const height = Math.max(...Array.from(pair.querySelectorAll<HTMLElement>("[data-desk-card]"), card => {
      const body = card.querySelector("[data-card-viewport] > div")!;
      return body.getBoundingClientRect().height + card.offsetHeight - card.clientHeight;
    }));
    pair.style.setProperty("--card-height", height + "px");
    if (metrics) pair.style.setProperty("--metrics-height", metrics.getBoundingClientRect().height + "px");
    pair.setAttribute("data-unfolding", "");
    pair.querySelectorAll("details, .fold").forEach(panel => observer.observe(panel));
  }
  function settle() {
    if (!pair.hasAttribute("data-unfolding")) return;
    for (const details of pair.querySelectorAll("details")) {
      const summary = details.querySelector("summary");
      if (details.open || (summary && details.getBoundingClientRect().bottom > summary.getBoundingClientRect().bottom)) return;
    }
    for (const panel of pair.querySelectorAll(".fold")) {
      if (panel.getAttribute("aria-hidden") === "false" || panel.getBoundingClientRect().height > 0) return;
    }
    unlock();
  }
  desktop.addEventListener("change", unlock);
  pair.addEventListener("click", lock, true);
  pair.addEventListener("toggle", settle, true);
  return () => {
    desktop.removeEventListener("change", unlock);
    pair.removeEventListener("click", lock, true);
    pair.removeEventListener("toggle", settle, true);
    unlock();
  };
}

// A response can replace one panel without changing the route, role or request.
// Announce just those content changes, leaving native disclosures to CSS.
const ResizePanels = createContext<() => void>(() => {});
export function usePanelChange(value: unknown) {
  const resize = useContext(ResizePanels);
  const previous = useRef(value);
  useLayoutEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    resize();
  }, [value, resize]);
}

// Measure in visual order because the primary card can be first on mobile.
// On interruption, start at the last painted height, even midway through a switch.
export function DeskStage({ scene, children }: { scene: string; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef<number[]>([]);
  const lastScene = useRef(scene);
  const [revision, resize] = useReducer(n => n + 1, 0);
  useLayoutEffect(() => {
    const node = content.current!;
    const switched = lastScene.current !== scene;
    lastScene.current = scene;
    const cards = Array.from(node.querySelectorAll<HTMLElement>("[data-desk-card]"));
    function order() {
      cards.sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft);
    }
    // The first owner/position read can take longer than a transition.
    // Hold the outgoing frame until the real result can be measured.
    if (node.querySelector("[data-checking]")) {
      order();
      cards.forEach((card, index) => {
        const height = previous.current[index];
        if (height) card.style.minHeight = height + "px";
      });
      return () => cards.forEach(card => card.style.removeProperty("min-height"));
    }
    const pair = node.querySelector<HTMLElement>("[data-paired]");
    const releasePair = pair && pairDisclosures(pair);
    function measure() {
      order();
      previous.current = cards.map(card => card.getBoundingClientRect().height);
    }
    const before = previous.current;
    measure();
    const animations: Animation[] = [];
    function release(card: HTMLElement) {
      card.removeAttribute("data-moving");
      card.style.removeProperty("--body-height");
    }
    if (before.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const options: KeyframeAnimationOptions = { duration: 210, easing: "ease-out", fill: "backwards" };
      // Read both final layouts before changing either grid item.
      const targets = cards.map((card, index) => {
        const viewport = card.querySelector<HTMLElement>("[data-card-viewport]") ?? card;
        return { card, viewport, height: previous.current[index], bodyHeight: viewport.getBoundingClientRect().height };
      });
      targets.forEach(({ card, viewport, height, bodyHeight }, index) => {
        // A single invitation becomes two independent panels on connect.
        // Reusing its height would clip the new form's submit button on mobile.
        if (before.length !== cards.length) {
          animations.push(viewport.animate({ opacity: [.65, 1] }, options));
          return;
        }
        if (before[index] && before[index] !== height) {
          card.style.setProperty("--body-height", bodyHeight + "px");
          card.setAttribute("data-moving", "");
          const resize = card.animate({ height: [before[index] + "px", height + "px"] }, { ...options, id: "desk-resize" });
          resize.onfinish = () => release(card);
          animations.push(resize);
        }
        if (!switched) return;
        // Keep the actual fields interactive, even during a fast reversal.
        // A whole-page transition would intercept the next click or tap.
        for (const heading of viewport.querySelectorAll("h3")) {
          animations.push(heading.animate({ opacity: [.65, 1], filter: ["blur(1px)", "blur(0px)"] }, options));
        }
        for (const text of viewport.querySelectorAll("dt, dd, label, [data-action-label]")) {
          if (text.closest("details:not([open])")) continue;
          animations.push(text.animate({ opacity: [.72, 1] }, options));
        }
      });
    }
    const observer = new ResizeObserver(measure);
    cards.forEach(card => observer.observe(card));
    return () => {
      observer.disconnect();
      // A click can interrupt this frame before ResizeObserver has run.
      // Read the animated boxes once more before cancelling their motion.
      cards.forEach((card, index) => {
        if (card.isConnected && card.hasAttribute("data-moving")) {
          previous.current[index] = card.getBoundingClientRect().height;
        }
      });
      animations.forEach(animation => { animation.onfinish = null; animation.cancel(); });
      cards.forEach(release);
      releasePair?.();
    };
  }, [scene, revision]);
  return <ResizePanels.Provider value={resize}>
    <div className={styles.stage} ref={content}>{children}</div>
  </ResizePanels.Provider>;
}

export function Workspace({ role, onRole, disabled, direct, scene, children }: {
  role: DeskRole; onRole: (role: DeskRole) => void; disabled: boolean; direct?: boolean;
  scene: string; children: ReactNode;
}) {
  return <div className={styles.workspace}>
    <h2 id="desk-title" tabIndex={-1}>Quote Desk</h2>
    <Modes direct={!!direct} />
    <Tabs label="Your role" items={["borrower", "dealer"] as const} selected={role}
      disabled={disabled} onSelect={onRole}>
      <DeskStage scene={(direct ? "direct" : "market") + "-" + role + "-" + scene}>{children}</DeskStage>
    </Tabs>
  </div>;
}
