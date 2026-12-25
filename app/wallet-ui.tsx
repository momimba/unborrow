"use client";

import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import type { Wallet } from "../lib/wallet.ts";
import { WalletError } from "../lib/wallet-error.ts";
import { WalletPicker } from "./wallet-picker";
import { localReview } from "./local-review";
import { Copy } from "./copy";
import { Digits } from "./figures";
import { ExplorerLink } from "./links";
import { Popover } from "./primitives";

export function StatusText({ message }: { message: string }) {
  return message.split(/(\b[CG][A-Z2-7]{55}\b|\b[a-f0-9]{64}\b|\bledger (?:is )?\d+\b|#\d+|\d[\d,]*(?:\.\d+)?)/gi)
    .map((part, i) => {
      if (!(i % 2)) return part;
      if (/^[a-f0-9]{64}$/.test(part)) return <ExplorerLink key={i} type="tx" value={part} compact />;
      if (/^C[A-Z2-7]{55}$/.test(part)) return <ExplorerLink key={i} type="contract" value={part} compact />;
      if (/^ledger /i.test(part)) {
        const pos = part.lastIndexOf(" ") + 1;
        return <span key={i}>{part.slice(0, pos)}<code>{part.slice(pos)}</code></span>;
      }
      return /^\d/.test(part) ? <Digits key={i} value={part} /> : <code key={i}>{part}</code>;
    });
}

const signedOut = () => "";
const noSubscription = () => () => {};

function useConnectionState() {
  const [trigger, setTrigger] = useState<HTMLElement>();
  const [wallet, setWallet] = useState<Wallet>();
  const [requested, setRequested] = useState(false);
  const [issue, setIssue] = useState<WalletError>();
  const [revision, reset] = useState(0);
  const who = useSyncExternalStore(wallet?.subscribe ?? noSubscription, wallet?.address ?? signedOut, signedOut);

  // The root layout owns one memory-only Kit. Public pages don't even load it
  // until someone opens the picker.
  useEffect(() => {
    if (!requested) return;
    let active = true;
    let instance: Wallet | undefined;
    const source = process.env.NODE_ENV === "development" && localReview ? localReview : import("../lib/wallet.ts");
    source.then(({ createWallet }) => {
      if (!active) return;
      instance = createWallet();
      setWallet(instance);
    }).catch(() => {
      if (active) {
        setIssue(new WalletError("unavailable"));
        setRequested(false);
      }
    });
    return () => { active = false; void instance?.dispose(); };
  }, [requested]);

  const disconnect = useCallback((reason?: WalletError) => {
    void wallet?.disconnect();
    setIssue(reason);
    reset(previous => previous + 1);
  }, [wallet]);

  useEffect(() => {
    if (who) return wallet?.watch(who, disconnect);
  }, [wallet, who, disconnect]);

  function open(event: MouseEvent<HTMLButtonElement>) {
    setTrigger(event.currentTarget);
    setRequested(true);
  }

  return { who, wallet, revision, issue, setIssue, disconnect, open, trigger, setTrigger };
}

const WalletContext = createContext<ReturnType<typeof useConnectionState> | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const connection = useConnectionState();
  const { trigger, setTrigger, wallet, issue, setIssue } = connection;
  return <WalletContext.Provider value={connection}>
    {children}
    {trigger && <WalletPicker trigger={trigger} wallet={wallet} issue={issue}
      onClose={() => { setTrigger(undefined); setIssue(undefined); }} />}
  </WalletContext.Provider>;
}

export function useConnection() {
  const connection = useContext(WalletContext);
  if (!connection) throw new Error("Missing wallet UI provider.");
  return connection;
}

// Only the connection crosses routes. Operation status belongs to the reviewed
// quote or desk, and is discarded with it on a disconnect or account change.
export function useWallet() {
  const { who, wallet, disconnect, issue } = useConnection();
  const [busy, setBusy] = useState(false);
  const [status, report] = useState("");
  const [error, fail] = useState("");
  const [ready, setReady] = useState(false);
  const running = useRef(false);
  useEffect(() => setReady(true), []);
  const signer = wallet?.signer();

  function clear() { report(""); fail(""); }

  async function run(fn: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    clear();
    try { await fn(); }
    catch (e) {
      report("");
      if (e instanceof WalletError && e.reason !== "denied" && signer?.isCurrent()) disconnect(e);
      else fail(e instanceof Error ? e.message : "Unexpected wallet or RPC error.");
    } finally { running.current = false; setBusy(false); }
  }

  function signing() {
    if (!who || !signer) throw new Error("Connect your wallet first.");
    return signer;
  }

  // Setup and cancellation still report provider-specific prompts from the client.
  const prompt = status.replace(" in Varial", " in your wallet");
  return { who, busy: busy || !ready, run, report, clear, signing, status: prompt, error: error || issue?.message };
}

export function WalletNotice({ status, error }: Pick<ReturnType<typeof useWallet>, "status" | "error">) {
  return <>
    {status && <p className="notice" role="status"><StatusText message={status} /></p>}
    {error && <p className="notice error" role="alert"><StatusText message={error} /></p>}
  </>;
}

export function ConnectWallet({ busy, focusAfter, label = "Connect Wallet" }: {
  busy?: boolean; focusAfter?: string; label?: string;
}) {
  const { open } = useConnection();
  return <button className="button primary wide" type="button" disabled={busy} data-focus-after={focusAfter}
    aria-haspopup="dialog" onClick={open}>{label}</button>;
}

export function HeaderWallet() {
  const { who, open, disconnect } = useConnection();
  const address = who.slice(0, 4) + "…" + who.slice(-4);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState(false);
  const expanded = !!who && opened;
  useLayoutEffect(() => {
    if (opened && !who) {
      setOpened(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }, [who, opened]);
  return <Popover open={expanded} onClose={() => setOpened(false)} className="wallet-popover"
    trigger={id => <button ref={trigger} type="button" className="connect"
      aria-haspopup={who ? undefined : "dialog"} aria-expanded={who ? expanded : undefined}
      aria-controls={who ? id : undefined} onClick={event => {
        if (who) setOpened(!expanded);
        else { setOpened(false); open(event); }
      }}>
      {who ? <><code>{address}</code><span className="caret" aria-hidden="true" /></> :
        <span>Connect<span className="wallet-label"> Wallet</span></span>}
    </button>}>
    {expanded && <div className="connected">
      <div className="connected-account">
        <img width="28" height="28" alt="" src="/varial-mark.svg" />
        <strong>Varial</strong>
        <code>{address}</code>
      </div>
      <Copy label="Copy address" caption="Copy address" value={who} variant="with-icon" />
      <button className="text-button disconnect" type="button" onClick={() => disconnect()}>
        <svg width="17" height="17" aria-hidden="true" viewBox="0 0 20 20" fill="none"
          stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 3H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4m-1-7h11m-4-4 4 4-4 4" />
        </svg>Disconnect
      </button>
    </div>}
  </Popover>;
}
