"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { CompactFigures } from "./figure-context";

// Mount only while open. showModal makes the rest of the document inert.
export function Dialog({ title, trigger, onClose, className, children }: {
  title: string; trigger: HTMLElement; onClose: () => void; className: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const path = usePathname();
  const origin = useRef(path);
  // Keep the dialog and its backdrop until the destination actually mounts.
  // A picker in the shared header can outlive the page that opened it.
  useLayoutEffect(() => {
    if (path !== origin.current) onClose();
  }, [path, onClose]);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      // Connecting can replace the opener with a disabled submit button.
      const target = trigger.isConnected ? trigger : document.getElementById(trigger.dataset.focusAfter ?? "");
      if (target?.matches(":disabled")) {
        // A newly mounted wallet desk enables its fields after the first commit.
        requestAnimationFrame(() => {
          if (target.isConnected && document.activeElement === document.body) target.focus({ preventScroll: true });
        });
      } else target?.focus({ preventScroll: true });
    };
  }, [trigger]);

  return <dialog ref={ref} aria-labelledby={id} className={className}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}
    onKeyDown={event => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      // WebKit can skip buttons on Tab. Include the install link when it appears.
      // Only the active tab participates in the dialog's tab sequence.
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        "button:enabled, a[href], input:enabled, textarea:enabled, select:enabled",
      )).filter(item => item.tabIndex >= 0 && !item.closest("[inert]") && item.getClientRects().length);
      const current = items.findIndex(item => item === document.activeElement);
      const next = current + (event.shiftKey ? -1 : 1);
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    }}>
    <h2 id={id}>{title}</h2>
    <button type="button" aria-label="Close" onClick={onClose}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none"
        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d="M4 4l10 10M14 4 4 14" />
      </svg>
    </button>
    {children}
  </dialog>;
}

export function Accordion({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <section className="accordion">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      {title}
    </button>
    <div id={id} className="fold" aria-hidden={!open} inert={!open}>
      <div><CompactFigures>{children}</CompactFigures></div>
    </div>
  </section>;
}

// Navigation and role tabs share a single moving indicator.
export function Indicator({ index }: { index: number }) {
  return <span aria-hidden="true" className="indicator" style={{ transform: "translateX(" + index * 100 + "%)" }} />;
}

export function Tabs<T extends string>({ label, items, selected, onSelect, disabled, children }: {
  label: string; items: readonly T[]; selected: T; onSelect: (item: T) => void; disabled?: boolean; children: ReactNode;
}) {
  const id = useId();
  const index = items.indexOf(selected);
  return <>
    <div role="tablist" aria-label={label} className="tabs" style={{ gridTemplateColumns: "repeat(" + items.length + ", 1fr)" }}>
      <Indicator index={index} />
      {items.map((item, i) => <button key={item} type="button" id={id + i}
        role="tab" aria-selected={selected === item} tabIndex={i === index ? 0 : -1}
        aria-controls={id} disabled={disabled} onClick={() => onSelect(item)}
        onKeyDown={event => {
          const keys: Record<string, number> = {
            ArrowLeft: (i + items.length - 1) % items.length, ArrowRight: (i + 1) % items.length,
            Home: 0, End: items.length - 1,
          };
          const next = keys[event.key];
          if (next === undefined) return;
          event.preventDefault();
          onSelect(items[next]);
          document.getElementById(id + next)?.focus({ preventScroll: true });
        }}>{item.charAt(0).toUpperCase() + item.slice(1)}</button>)}
    </div>
    <div role="tabpanel" id={id} aria-labelledby={id + index}>{children}</div>
  </>;
}

export function useDismiss(open: boolean, anchor: RefObject<HTMLElement | null>, close: () => void,
  content?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      const node = event.target as Node;
      if (!anchor.current?.contains(node) && !content?.current?.contains(node)) close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (anchor.current?.contains(document.activeElement)) {
        anchor.current.querySelector<HTMLElement>("[aria-expanded]")?.focus();
      }
      close();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, anchor, close, content]);
}

export function Popover({ open, onClose, trigger, children, className = "" }: {
  open: boolean; onClose: () => void; trigger: (id: string) => ReactNode; children: ReactNode; className?: string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismiss(open, anchor, onClose);
  return <div ref={anchor} className={"popover " + className} data-popover-open={open}>
    {trigger(id)}
    <div id={id} className="popover-content" inert={!open}>{children}</div>
  </div>;
}

export function DottedTooltip({ children, tip, label }: { children: ReactNode; tip: ReactNode; label?: string }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<"hover" | "focus" | "tap" | null>(null);
  const [mounted, setMounted] = useState(false);
  const open = !!mode;
  useEffect(() => setMounted(true), []);
  useDismiss(open, anchor, () => setMode(null), content);

  // The portal lets an explanation escape a clipped accordion or scrolling panel.
  useLayoutEffect(() => {
    if (!open) return;
    function position() {
      const bubble = content.current;
      if (!bubble || !anchor.current) return;
      const rect = anchor.current.getBoundingClientRect();
      const width = bubble.offsetWidth, height = bubble.offsetHeight;
      const maxLeft = document.documentElement.clientWidth - width - 12;
      const row = anchor.current.closest('[data-tooltip-side="right"]');
      const action = row?.querySelector("a")?.getBoundingClientRect();
      const beside = row && rect.right + 10 <= maxLeft &&
        (!action || action.top >= rect.bottom || rect.right + 10 + width + 8 <= action.left);
      const left = beside ? rect.right + 10 : Math.max(12, Math.min(rect.left + (rect.width - width) / 2, maxLeft));
      const above = row || rect.top >= height + 84;
      const top = beside ? rect.top + (rect.height - height) / 2 : above ? rect.top - height - 10 : rect.bottom + 10;
      bubble.style.left = left + "px";
      bubble.style.top = Math.max(8, Math.min(innerHeight - height - 8, top)) + "px";
      bubble.style.transformOrigin = beside ? "left" : above ? "bottom" : "top";
      if (rect.bottom < 0 || rect.top > innerHeight) setMode(null);
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);

  return <>
    <button type="button" className={label ? "help-trigger" : "term"} aria-label={label}
      ref={anchor} aria-describedby={id} aria-expanded={open}
      onPointerEnter={e => { if (e.pointerType === "mouse" && !open) setMode("hover"); }}
      onPointerLeave={() => { if (mode === "hover") setMode(null); }}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setMode("focus"); }}
      onBlur={() => setMode(null)}
      onClick={() => setMode(mode === "tap" ? null : "tap")}>{children}</button>
    {mounted && createPortal(<span id={id} className="tooltip" ref={content} role="tooltip"
      data-popover-open={open}>{tip}</span>, document.body)}
  </>;
}

export function Help({ label, symbol = "?", children }: { label: string; symbol?: "?" | "!"; children: ReactNode }) {
  return <DottedTooltip label={label} tip={children}><span aria-hidden="true">{symbol}</span></DottedTooltip>;
}

export function Term({ name }: { name: keyof typeof explanations }) {
  return <DottedTooltip tip={explanations[name]}>{name}</DottedTooltip>;
}

const explanations = {
  "Max repay cap": "The most USDC the dealer authorizes. If the accrued debt exceeds this amount, the close cannot proceed.",
  "Unused USDC": "The pool uses only the USDC needed to repay the debt. The difference goes back to the dealer in the same transaction.",
  "Network fee": "Stellar charges a fee in XLM. The confirmed amount accounts for any fee refund and includes storage rent.",
  "Est. remaining collateral": "Estimated collateral remaining in the lending pool at your payout limit.",
  "Remaining collateral": "This XLM remains in the borrower's position in the lending pool.",
};
