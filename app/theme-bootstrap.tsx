"use client";

import { useServerInsertedHTML } from "next/navigation";
import { useRef } from "react";

// Keep the static HTML light. Only an exact cookie match opts in before paint.
const themeScript = String.raw`try{if(/(?:^|;\s*)cq_theme=dark(?:;|$)/.test(document.cookie))document.documentElement.dataset.theme="dark"}catch{}`;

export function ThemeBootstrap() {
  const inserted = useRef(false);
  // Emit once per document, outside the tree React can remount during error recovery.
  useServerInsertedHTML(() => {
    if (inserted.current) return null;
    inserted.current = true;
    return <script dangerouslySetInnerHTML={{ __html: themeScript }} />;
  });
  return null;
}
