"use client";

import type { HTMLAttributes } from "react";
import { useVisibleMotion } from "./use-visible-motion";
import styles from "./desk-raster.module.css";

export default function DeskCard({ as: Tag = "div", side = "single", className = "", bodyClassName, children, ...props }: HTMLAttributes<HTMLElement> & {
  as?: "div" | "section" | "article"; side?: "start" | "end" | "single"; bodyClassName?: string;
}) {
  const surface = useVisibleMotion<HTMLDivElement>();
  return <Tag {...props} data-desk-card={side} className={styles.card + " " + className}>
    <div ref={surface} aria-hidden="true" className={styles.perimeter}>
      <div className={styles.dots} />
    </div>
    {side === "single" ? children : <div className={styles.viewport} data-card-viewport="">
      <div className={bodyClassName}>{children}</div>
    </div>}
  </Tag>;
}
