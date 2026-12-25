"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { useDismiss } from "../primitives";
import { When } from "./shared";
import styles from "./expiry.module.css";

const choices = [5, 10, 15, 30];

export function Expiry({ minutes, asOf, disabled, change }: {
  minutes: number; asOf: number; disabled: boolean; change: (minutes: number) => void;
}) {
  return <div className={styles.row}>
    <details>
      <summary>Advanced settings</summary>
      <dl>
        <div><dt>Snapshot</dt><dd><When seconds={asOf} date /></dd></div>
        <div><dt>Request expires</dt><dd><When seconds={asOf + minutes * 60} date /></dd></div>
      </dl>
    </details>
    <Picker buttonId="exit-expiry" label="Request expiry" prefix="Expiry: " disabled={disabled}
      options={choices.map(n => n + " min")} selected={choices.indexOf(minutes)} change={i => change(choices[i])} />
  </div>;
}

export function Picker({ buttonId, label, prefix, disabled, options, selected, change, compact }: {
  buttonId?: string; label: string; prefix?: string; disabled: boolean; options: string[];
  selected: number; change: (index: number) => void; compact?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState<number>();
  const open = active !== undefined && !disabled;
  const close = () => setActive(undefined);
  useDismiss(open, anchor, close);

  useLayoutEffect(() => {
    if (disabled) setActive(undefined);
    if (!open) return;
    function place() {
      const bounds = anchor.current!.getBoundingClientRect();
      const panel = list.current!;
      const below = innerHeight - bounds.bottom;
      panel.toggleAttribute("data-above", below < panel.offsetHeight + 16 && bounds.top - 64 > below);
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, disabled]);

  function choose(index: number) {
    if (open && index !== selected) change(index);
    close();
  }

  return <div className={styles.picker} ref={anchor} data-popover-open={open} data-compact={compact}>
    <button type="button" disabled={disabled} id={buttonId} role="combobox" aria-label={label}
      aria-expanded={open} aria-haspopup="listbox" aria-controls={id}
      aria-activedescendant={open ? id + "-" + active : undefined}
      onClick={() => open ? close() : setActive(selected)}
      onKeyDown={event => {
        const index = active ?? selected;
        switch (event.key) {
          case "ArrowDown": setActive(open ? Math.min(index + 1, options.length - 1) : index); break;
          case "ArrowUp": setActive(open ? Math.max(index - 1, 0) : index); break;
          case "Home": setActive(0); break;
          case "End": setActive(options.length - 1); break;
          case "Enter":
          case " ": if (open) choose(index); else setActive(index); break;
          case "Tab": close(); return;
          default: return;
        }
        event.preventDefault();
      }}>
      <span>{prefix}{options[selected]}</span>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m3.5 6 4.5 4.5L12.5 6" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
    <ul id={id} role="listbox" aria-label={label} ref={list} inert={!open}>
      {options.map((value, i) => <li key={value} role="option" id={id + "-" + i} aria-selected={i === selected}
        data-active={active === i} onPointerMove={() => open && setActive(i)} onMouseDown={event => event.preventDefault()}
        onClick={() => choose(i)}>
        {value}
        {i === selected && <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true">
          <path d="m3 9 4 4 8-8" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>}
      </li>)}
    </ul>
  </div>;
}
