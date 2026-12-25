"use client";

import { useEffect, useRef, useState } from "react";

function CopyIcon({ message }: { message: string }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    {message ? <path d={message === "Copied" ? "M3 10l5 5 9-10" : "M5 5l10 10M5 15 15 5"} /> : <>
      <rect x="7" y="7" width="10" height="11" rx="2" />
      <path d="M4 13H3.5A1.5 1.5 0 0 1 2 11.5v-8A1.5 1.5 0 0 1 3.5 2h7A1.5 1.5 0 0 1 12 3.5V4" />
    </>}
  </svg>;
}

export function Copy({ value, label, caption = "Copy", variant = "text", disabled }: {
  value: string; label: string; caption?: string; disabled?: boolean;
  variant?: "text" | "with-icon" | "icon" | "primary" | "secondary";
}) {
  const [message, setMessage] = useState("");
  const writing = useRef(false);
  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(""), 3000);
    return () => clearTimeout(timeout);
  }, [message]);
  const action = variant === "primary" || variant === "secondary";
  const className = action ? "button wide " + variant : variant === "icon" ? "text-button icon-only" : "text-button";
  return <button type="button" className={className + " copy"} disabled={disabled} aria-label={message || label}
    data-feedback={!!message} data-copied={message === "Copied"} onClick={async () => {
      if (writing.current) return;
      writing.current = true;
      setMessage("");
      try {
        await navigator.clipboard.writeText(value.startsWith("/") ? location.origin + value : value);
        setMessage("Copied");
      } catch { setMessage("Copy failed"); }
      finally { writing.current = false; }
    }}>
    <span>{variant !== "text" && <CopyIcon message="" />}{variant !== "icon" && caption}</span>
    <span aria-live="polite" aria-atomic="true">
      {message && variant === "icon" ? <><CopyIcon message={message} /><span className="copy-result">{message}</span></> : message}
    </span>
  </button>;
}
