import { useEffect, useState } from "react";
import type { LocalReview } from "../app/local-review";
import { Direct, fillExample, replayQuote } from "./direct";
import { createRequests } from "./market";
import { demoWallet } from "./wallet";
import { openScreen } from "./open-screen";
import { dealerPath, direct, groups, rfqHash, route, sandboxHash, walkthrough } from "./scenes";
import "./panel.css";

function go(screen: string) {
  const target = route(screen);
  if (location.pathname + location.search + location.hash === target) location.reload();
  else location.assign(target);
}

// A full document navigation starts a fresh, isolated review, or leaves it
// entirely. Keep local desk tab switches and same-page anchors in place.
function navigate(event: MouseEvent) {
  const link = event.target instanceof Element && event.target.closest("a");
  if (!link || link.origin !== location.origin || link.hasAttribute("download") ||
    link.closest('[aria-label="Quote mode"]') || link.getAttribute("href")?.startsWith("#")) return;
  const path = link.pathname;
  let href = link.href;
  if (path === "/receipt/" + rfqHash) href = route("09d");
  if (path === "/receipt/" + sandboxHash) {
    href = location.pathname === "/quote/preview-direct-settled"
      ? route("10g") : path + "?source=saved_archive&from=preview";
  }
  if (path === "/quote/preview-direct" && !link.search) href = route("10d");
  if (path === dealerPath && !link.search) href = route("05a");
  if (link.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    link.href = href;
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  location.assign(href);
}

function Panel({ scene }: { scene: string }) {
  const [expanded, expand] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("review-pending", event => setPending((event as CustomEvent<boolean>).detail), { signal });
    document.addEventListener("click", navigate, { signal, capture: true });
    const timer = setTimeout(() => {
      openScreen(scene, signal).catch(error => {
        if (!signal.aborted) { setFailure(error.message); expand(true); }
      });
    }, 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [scene]);
  const archived = /^09[abc]$/.test(scene);
  const demo = !scene.startsWith("/");
  const step = walkthrough.indexOf(scene);
  const next = step < 0 ? undefined : walkthrough[step + 1];

  return <aside id="local-review" data-mode={archived ? "archive" : demo ? "demo" : "preview"}
    aria-label="Local review" onKeyDown={event => { if (event.key === "Escape") expand(false); }}>
    <button type="button" aria-label="Local fixtures" aria-expanded={expanded} aria-controls="review-options"
      onClick={() => expand(!expanded)}>
      {demo ? "Local demo" : "Local"}
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m3 10 5-5 5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </button>
    <div id="review-options" hidden={!expanded}>
      <label htmlFor="review-screen">Local fixtures</label>
      <select id="review-screen" value={scene} onChange={event => go(event.target.value)}>
        {groups.map(([label, entries]) => <optgroup label={label} key={label}>
          {Object.entries(entries).map(([id, title]) =>
            <option key={id} value={id}>{/^\d/.test(id) ? id + " " : ""}{title}</option>)}
        </optgroup>)}
      </select>
      <p>No live wallet or transactions</p>
      {failure && <p role="alert">{failure}</p>}
      {scene === "/sandbox?preview=review" && <p>Dealer A is a comparison example. Dealer B uses the archived quote.</p>}
      {Object.hasOwn(direct, scene) && <p>Archived direct quote. The sample uses the first recorded position. No new signatures.</p>}
      {["10a", "10b", "10c"].includes(scene) && <button type="button" className="fill-direct"
        onClick={() => { fillExample(); expand(false); }}>Use sample borrower</button>}
      {archived && <p>Archived amounts. Dealer balances and comparison are simulated.</p>}
      <div className="preview-nav">
        <button type="button" onClick={() => go(scene)}>Restart</button>
        {next && <button type="button" onClick={() => go(next)}>Next {next}</button>}
      </div>
    </div>
    {pending && <button className="text-button" onClick={() => window.dispatchEvent(new Event("review-continue"))}>
      Continue demo
    </button>}
  </aside>;
}

export function createSession(scene: string): LocalReview {
  const visual = scene === "close-active";
  return {
    createWallet: () => demoWallet(scene),
    request: createRequests(visual ? "08a" : scene),
    // Appearance only. The underlying selection stays disabled, with no signing handler on this button.
    closePreview: visual ? <button type="button" className="button primary wide" disabled style={{ opacity: 1 }}>
      Sign and submit close
    </button> : undefined,
    call: replayQuote,
    Panel: () => <Panel scene={scene} />,
    Direct,
  };
}
