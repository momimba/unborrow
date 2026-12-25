"use client";

import { useEffect, useRef } from "react";
import { Mark } from "./icons";
import { animateField } from "./field-motion";
import { makeField, stencil } from "./ledger-ink";
import styles from "./home.module.css";

export default function LedgerField() {
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const box = stage.current!;
    const canvas = surface.current!;
    const hero = canvas.parentElement!;
    const copy = hero.querySelector<HTMLElement>("." + styles.pitch)!;
    const context = canvas.getContext("2d");
    if (!context || typeof Path2D === "undefined" || !Path2D.prototype.addPath) {
      canvas.removeAttribute("data-pending");
      return;
    }

    const mark = stencil(box.querySelectorAll<SVGPathElement>("path"));
    let field: ReturnType<typeof makeField>;
    const loop = animateField(canvas, [box, copy], {
      rebuild() {
        const area = canvas.getBoundingClientRect(), bounds = box.getBoundingClientRect();
        const pitch = copy.getBoundingClientRect();
        // Keep the entire rotating stencil at full opacity, even on short screens.
        const fade = Math.max(0, Math.min(180, area.bottom - bounds.bottom));
        canvas.style.setProperty("--field-fade", fade + "px");
        field = makeField(context, mark, area, bounds, pitch, document.documentElement.dataset.theme === "dark", devicePixelRatio);
        canvas.toggleAttribute("data-ready", Boolean(field));
        canvas.removeAttribute("data-pending");
      },
      // The original start pose is a three-quarter view of the U.
      paint: (elapsed, _, moving) => field?.draw(moving ? elapsed : 0),
      leave,
    });
    function follow(event: PointerEvent) {
      const time = loop.pointerTime(event);
      if (!field || time === null) return;
      const area = canvas.getBoundingClientRect();
      field.light(event.clientX - area.left, event.clientY - area.top, time);
    }
    function leave() { field?.leave(); }
    hero.addEventListener("pointermove", follow);
    hero.addEventListener("pointerleave", leave);
    return () => {
      loop.dispose();
      hero.removeEventListener("pointermove", follow);
      hero.removeEventListener("pointerleave", leave);
    };
  }, []);

  return <>
    <canvas className={styles.field} ref={surface} aria-hidden="true" data-pending="" />
    <div ref={stage} className={styles.stage} aria-hidden="true"><Mark /></div>
  </>;
}
