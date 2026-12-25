"use client";

import { useServerInsertedHTML } from "next/navigation";
import { useRef } from "react";

// The static page is dark. Apply a saved light preference before the first paint.
const themeScript = String.raw`try{if(/(?:^|;\s*)cq_theme=light(?:;|$)/.test(document.cookie))document.documentElement.dataset.theme="light"}catch{}`;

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
