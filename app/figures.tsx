"use client";

import { useContext, useLayoutEffect, useRef } from "react";
import { amount } from "../lib/terms.ts";
import { FigureContext } from "./figure-context";
import { Coin } from "./icons";

export { CompactFigures } from "./figure-context";

export function Digits({ value, live = false }: { value: string | number; live?: boolean }) {
  const compact = useContext(FigureContext);
  if (compact && !live) return <span className="digits">{value}</span>;
  return <DigitSlots text={String(value)} live={live} />;
}

// Key places from the decimal end to keep fractional columns stable when the integer length changes.
function DigitSlots({ text, live }: { text: string; live: boolean }) {
  const last = useRef(text);
  const group = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = text;
    if (!live || previous === text || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animations: Animation[] = [];
    group.current?.querySelectorAll<HTMLElement>("[data-place]").forEach(slot => {
      if (previous.at(-Number(slot.dataset.place)) === slot.textContent) return;
      animations.push(slot.animate(
        [{ transform: "translateY(.22em)" }, { transform: "translateY(0)" }],
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      ));
    });
    return () => animations.forEach(a => a.cancel());
  }, [text, live]);
  return <span className="digits" ref={group}>{Array.from(text, (character, index) => {
    const place = text.length - index;
    return /[0-9]/.test(character)
      ? <span data-place={place} key={place}>{character}</span> : character;
  })}</span>;
}

type Asset = "XLM" | "USDC";

export function Quantity({ value, unit, live, compact }: {
  value: string | number; unit: string; live?: boolean; compact?: boolean;
}) {
  const record = useContext(FigureContext);
  const display = compact && typeof value === "string" && value.includes(".") ? value.replace(/\.?0+$/, "") : value;
  return <span className={record ? "amount compact-amount" : "amount"}>
    <Digits value={display} live={live} />
    {record === "icons" && (unit === "XLM" || unit === "USDC") && <Coin asset={unit} />}
    {" "}<span className="asset" title={unit}>{unit}</span>
  </span>;
}

export function Amount({ raw, asset, compact, live }: {
  raw: string | bigint; asset: Asset; compact?: boolean; live?: boolean;
}) {
  return <Quantity value={amount(raw)} unit={asset} compact={compact} live={live} />;
}
